import { Router, Request, Response } from 'express';
import { runCampaignCompiler } from '../ai/langgraph/state-machine';
import { requireAuth } from '../middleware/auth';
import { prisma } from '../lib/prisma';
import { PlannerMemoryService } from '../services/planner-memory.service';

const router = Router();
const plannerMemoryService = new PlannerMemoryService();

// Canonical tool names (see config/demo-stack.ts's canonicalToolName) that
// can actually deliver a campaign send, per action-resolver.ts's real
// SEND_ACTIONS handling. Apollo/Hunter/BetterContacts/Calendly are
// sourcing/enrichment/scheduling only — deliberately excluded.
const SEND_CAPABLE_TOOLS = new Set(['Smartlead', 'Brevo', 'Instantly', 'HeyReach']);

// Every route requires real auth, including /plan and GET / — these used to
// be exempted "for testing", which meant anyone could create campaigns
// (burning LLM calls) or list campaigns unauthenticated, and silently fell
// back to an auto-created demo operator with a hardcoded plaintext password.
router.use(requireAuth);

router.post('/send-test', async (req: Request, res: Response) => {
  try {
    const { subject, body } = req.body;
    const toEmail = req.user?.email;

    if (!toEmail) {
      return res.status(401).json({ success: false, error: 'Unauthorized: No logged-in email found.' });
    }

    const brevoApiKey = process.env.BREVO_API_KEY;
    const brevoSenderName = process.env.BREVO_SENDER_NAME || "Qhord Demo";
    const brevoSenderEmail = process.env.BREVO_SENDER_EMAIL || "v.rajendran@crayonbiz.com";

    if (!brevoApiKey) {
      console.error("BREVO_API_KEY not found, falling back to console log");
      console.log("=== EMAIL PREVIEW ===");
      console.log("TO:", toEmail);
      console.log("SUBJECT:", subject);
      console.log("BODY:", body);
      return res.json({ success: true, message: `Test email logged to console` });
    }

    const brevoPayload = {
      sender: {
        name: brevoSenderName,
        email: brevoSenderEmail
      },
      to: [
        {
          email: toEmail
        }
      ],
      subject: `[Preview] ${subject || 'No Subject'}`,
      textContent: body || 'No content'
    };

    const response = await fetch("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: {
        "api-key": brevoApiKey,
        "Content-Type": "application/json",
        "Accept": "application/json"
      },
      body: JSON.stringify(brevoPayload)
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      console.error("Brevo API error:", errorData);
      throw new Error(`Brevo API responded with status: ${response.status}`);
    }

    console.log("=== EMAIL SENT VIA BREVO ===");
    console.log("FROM:", `"${brevoSenderName}" <${brevoSenderEmail}>`);
    console.log("TO:", toEmail);
    console.log("SUBJECT:", subject);

    return res.json({ success: true, message: `Test email sent` });
  } catch (error) {
    console.error('Test email sending error:', error);
    return res.status(500).json({ success: false, error: 'Failed to send test email' });
  }
});

interface CampaignPlanRequest {
  prompt: string;
  // Raw builder wizard state (form fields, email/LinkedIn steps), stored
  // as-is so the builder can reload and prefill itself when editing later.
  builderConfig?: Record<string, unknown>;
  // The client this campaign is being built for (the active client in the
  // dashboard's client switcher). Without this, campaigns silently land on
  // whichever client the operator created first.
  clientId?: string;
  // Set when re-building from the Edit flow — the existing campaign to
  // update in place instead of creating a duplicate.
  campaignId?: string;
  // Hand-picked leads (from a CSV upload or manual entry). When present,
  // the campaign runs against exactly this list instead of having the AI
  // pipeline re-source leads by criteria at execution time.
  manualLeads?: Array<{
    email: string;
    name?: string;
    company?: string;
    title?: string;
    location?: string;
  }>;
}

interface CampaignPlanResponse {
  success: boolean;
  campaignId?: string;
  plan?: any;
  estimatedCost?: number;
  estimatedDuration?: number;
  warnings?: string[];
  memoryInsights?: {
    summary: string;
    recommendedTools: string[];
    confidence: number;
    basedOnCampaigns: number;
    suggestions: string[];
  };
  error?: string;
}

/**
 * POST /api/campaigns/plan
 * Create a campaign plan from natural language prompt
 */
router.post('/plan', async (req: Request, res: Response) => {
  try {
    const { prompt, builderConfig, clientId: requestedClientId, campaignId: editCampaignId, manualLeads } = req.body as CampaignPlanRequest;

    if (!prompt || typeof prompt !== 'string' || prompt.trim().length === 0) {
      return res.status(400).json({
        success: false,
        error: 'Prompt is required and must be a non-empty string'
      } as CampaignPlanResponse);
    }

    const operatorId = req.user!.id;
    let clientId: string | null;

    if (requestedClientId) {
      // Use the client actively selected in the dashboard, but verify
      // the operator actually owns it before trusting it.
      const ownedClient = await prisma.client.findFirst({
        where: { id: requestedClientId, created_by_operator_id: operatorId },
        select: { id: true }
      });
      if (!ownedClient) {
        return res.status(400).json({
          success: false,
          error: 'Selected client not found for this operator'
        } as CampaignPlanResponse);
      }
      clientId = ownedClient.id;
    } else {
      clientId = await getClientIdForOperator(operatorId);
    }

    if (!clientId) {
      return res.status(400).json({
        success: false,
        error: 'No client found for this operator'
      } as CampaignPlanResponse);
    }

    // Get active tools
    const activeTools = await getActiveToolsForClient(operatorId, clientId);

    // DEF-007: a client with only Apollo (or any non-sending tool) connected
    // used to compile a campaign with zero send steps — a real campaign row,
    // looking like a success, that could never actually send anything. Apollo
    // is a sourcing/enrichment tool here (see action-resolver.ts — it has no
    // send action), not a sending channel, so this is checked before running
    // the compiler at all rather than discovering it after the fact.
    const hasSendCapableTool = activeTools.some((t) => SEND_CAPABLE_TOOLS.has(t));
    if (!hasSendCapableTool) {
      return res.status(400).json({
        success: false,
        error: 'This client has no connected channel that can actually send a campaign (Smartlead, Brevo, Instantly, or HeyReach). Connect one in Tools settings before building a campaign.'
      } as CampaignPlanResponse);
    }

    const memoryInsights = await plannerMemoryService.getInsights(operatorId, prompt, activeTools);

    // Run the campaign compiler
    const result = await runCampaignCompiler(prompt, activeTools, operatorId, clientId);

    if (result.error) {
      return res.status(400).json({
        success: false,
        error: result.error
      } as CampaignPlanResponse);
    }

    if (!result.campaignId) {
      return res.status(500).json({
        success: false,
        error: 'Campaign was not created successfully'
      } as CampaignPlanResponse);
    }

    // The compiler always creates a fresh campaign row (the langgraph
    // pipeline has no concept of "update"). When this request came from
    // editing an existing campaign, fold that fresh result into the
    // original row instead of leaving both around as a duplicate.
    let finalCampaignId = result.campaignId;
    if (editCampaignId && editCampaignId !== result.campaignId) {
      const targetCampaign = await prisma.campaign.findFirst({
        where: { id: editCampaignId, created_by_operator_id: operatorId }
      });
      const freshCampaign = targetCampaign
        ? await prisma.campaign.findUnique({ where: { id: result.campaignId } })
        : null;

      if (targetCampaign && freshCampaign) {
        await prisma.$transaction([
          prisma.campaignStep.deleteMany({ where: { campaign_id: editCampaignId } }),
          prisma.campaignStep.updateMany({
            where: { campaign_id: result.campaignId },
            data: { campaign_id: editCampaignId }
          }),
          prisma.campaign.update({
            where: { id: editCampaignId },
            data: {
              name: freshCampaign.name,
              description: freshCampaign.description,
              manifest: freshCampaign.manifest as any,
              estimated_cost: freshCampaign.estimated_cost,
              estimated_duration: freshCampaign.estimated_duration,
              status: 'draft'
            }
          }),
          // Rebuilding an approved/pending/executing campaign resets it to
          // draft above — any approval record still sitting in 'pending' no
          // longer reflects what's actually being asked for, so it shouldn't
          // be approvable as-is. Approved/rejected history stays untouched.
          prisma.campaignApproval.updateMany({
            where: { campaign_id: editCampaignId, status: 'pending' },
            data: { status: 'superseded' }
          }),
          prisma.campaign.delete({ where: { id: result.campaignId } })
        ]);

        finalCampaignId = editCampaignId;
      }
    }

    if (manualLeads && manualLeads.length > 0) {
      const leadRows = manualLeads
        .filter((l) => l.email && l.email.includes('@'))
        .map((l) => {
          const [firstName, ...rest] = (l.name || '').trim().split(/\s+/).filter(Boolean);
          return {
            client_id: clientId,
            campaign_id: finalCampaignId,
            email: l.email.trim(),
            first_name: firstName || '',
            last_name: rest.join(' '),
            title: l.title || '',
            company_name: l.company || '',
            location: l.location || '',
            source: 'csv',
            status: 'new',
            enriched: false
          };
        });

      if (leadRows.length > 0) {
        // Editing an existing campaign replaces its lead list rather than
        // appending to it, matching what the wizard shows the user.
        await prisma.$transaction([
          prisma.lead.deleteMany({ where: { campaign_id: finalCampaignId } }),
          prisma.lead.createMany({ data: leadRows })
        ]).catch((err) => console.error('Failed to save campaign leads', err));
      }
    }

    if (builderConfig) {
      const dailyLimitRaw = (builderConfig as any).dailyLimit;
      const dailyLimit = Number.isFinite(dailyLimitRaw) && dailyLimitRaw > 0 ? Math.floor(dailyLimitRaw) : null;

      await prisma.campaign.update({
        where: { id: finalCampaignId },
        data: {
          builder_config: builderConfig as any,
          ...(dailyLimit ? { daily_send_limit: dailyLimit } : {})
        }
      }).catch((err) => console.error('Failed to save builder config on campaign', err));

      // The AI-compiled send step only ever carries a hardcoded placeholder
      // subject and no body at all — wire in what was actually written in
      // the wizard's messaging step so a launched campaign sends the real
      // email instead of generic filler content. 'send_campaign' is the one
      // action the email-send step uses regardless of which tool
      // (Brevo/Smartlead) ends up resolving it, so no tool filter is needed.
      const emailSteps = (builderConfig as any).emailSteps;
      const firstEmail = Array.isArray(emailSteps) ? emailSteps[0] : null;
      if (firstEmail?.subject || firstEmail?.body) {
        const sendSteps = await prisma.campaignStep.findMany({
          where: {
            campaign_id: finalCampaignId,
            action: 'send_campaign'
          }
        });
        for (const step of sendSteps) {
          const params = (step.params as Record<string, unknown>) || {};
          await prisma.campaignStep.update({
            where: { id: step.id },
            data: {
              params: {
                ...params,
                subject: firstEmail.subject || params.subject,
                htmlContent: firstEmail.body || ''
              }
            }
          }).catch((err) => console.error('Failed to wire real email content into send step', err));
        }
      }
    }

    // Return success response
    const response: CampaignPlanResponse = {
      success: true,
      campaignId: finalCampaignId,
      plan: result.validatedPlan,
      estimatedCost: result.validatedPlan?.estimated_cost,
      estimatedDuration: result.validatedPlan?.estimated_duration,
      warnings: result.warnings,
      memoryInsights
    };

    res.status(201).json(response);

  } catch (error) {
    console.error('Campaign plan error:', error);
    res.status(500).json({
      success: false,
      error: 'Internal server error while creating campaign plan'
    } as CampaignPlanResponse);
  }
});

/**
 * GET /api/campaigns
 * List campaigns for the authenticated user
 */
router.get('/', async (req: Request, res: Response) => {
  try {
    const operatorId = req.user!.id;
    const { clientId } = req.query;

    const campaigns = await prisma.campaign.findMany({
      where: {
        created_by_operator_id: operatorId,
        ...(clientId ? { client_id: clientId as string } : {}),
        status: {
          not: 'workflow_template'
        }
      },
      include: {
        _count: {
          select: {
            steps: true
          }
        }
      } as any,
      orderBy: {
        created_at: 'desc'
      },
      take: 50
    });

    res.json({
      campaigns: campaigns.map(campaign => ({
        id: campaign.id,
        clientId: campaign.client_id,
        name: campaign.name,
        description: campaign.description,
        status: campaign.status,
        estimatedCost: campaign.estimated_cost,
        estimatedDuration: campaign.estimated_duration,
        stepCount: (campaign as any)._count?.steps ?? 0,
        createdAt: campaign.created_at
      }))
    });

  } catch (error) {
    console.error('List campaigns error:', error);
    res.status(500).json({ error: 'Failed to fetch campaigns' });
  }
});

/**
 * GET /api/campaigns/:id
 * Get detailed campaign information
 */
router.get('/:id', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;

    const campaign = await prisma.campaign.findFirst({
      where: {
        id,
        created_by_operator_id: req.user!.id,
        status: {
          not: 'workflow_template'
        }
      },
      include: {
        steps: {
          orderBy: {
            step_order: 'asc'
          }
        }
      }
    });

    if (!campaign) {
      return res.status(404).json({ error: 'Campaign not found' });
    }

    res.json({
      campaign: {
        id: campaign.id,
        name: campaign.name,
        description: campaign.description,
        status: campaign.status,
        manifest: campaign.manifest,
        builderConfig: (campaign as any).builder_config ?? null,
        estimatedCost: campaign.estimated_cost,
        estimatedDuration: campaign.estimated_duration,
        steps: campaign.steps.map(step => ({
          id: step.id,
          order: step.step_order,
          tool: step.tool_name,
          action: step.action,
          params: step.params,
          status: step.status,
          dependencies: step.dependencies
        })),
        createdAt: campaign.created_at,
        updatedAt: campaign.updated_at
      }
    });

  } catch (error) {
    console.error('Get campaign error:', error);
    res.status(500).json({ error: 'Failed to fetch campaign' });
  }
});

/**
 * DELETE /api/campaigns/:id
 * Delete a campaign (and its steps/approvals/queue entry via cascade).
 * Leads and deals that reference this campaign keep existing but lose the link.
 */
router.delete('/:id', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;

    const campaign = await prisma.campaign.findFirst({
      where: { id, created_by_operator_id: req.user!.id }
    });

    if (!campaign) {
      return res.status(404).json({ error: 'Campaign not found' });
    }

    await prisma.campaign.delete({ where: { id } });

    res.status(204).send();
  } catch (error) {
    console.error('Delete campaign error:', error);
    res.status(500).json({ error: 'Failed to delete campaign' });
  }
});

/**
 * Helper function to get active tools for a client
 */
async function getActiveToolsForClient(operatorId: string, clientId?: string): Promise<string[]> {
  try {
    // Scoped to the specific client being built for — this previously
    // queried every tool the operator ever connected across ALL their
    // clients, so a campaign for Client A could "see" Client B's Smartlead
    // connection as if it were available here.
    const toolAccounts = await prisma.clientToolAccount.findMany({
      where: {
        created_by_operator_id: operatorId,
        ...(clientId ? { client_id: clientId } : {})
      },
      select: {
        tool_name: true
      },
      distinct: ['tool_name']
    });

    const { getEnvToolsForDemoStack, useFreeDemoStack, canonicalToolName } = await import('../config/demo-stack');
    // tool_name is stored however the Connect flow sent it (lowercase
    // tool_id, e.g. "smartlead"/"bettercontact") — normalize to the
    // display-cased form the AI compiler actually checks for
    // ("Smartlead"/"BetterContacts"), or a real connection is invisible to it.
    const tools = new Set<string>(toolAccounts.map((account) => canonicalToolName(account.tool_name)));

    // Only fall back to Qhord's own env-configured tools when demo-stack
    // mode is actually on, or when this client has no real tools connected
    // at all — otherwise a client with their own Apollo account shouldn't
    // silently also get the server's own Brevo sender added in.
    if (useFreeDemoStack() || tools.size === 0) {
      for (const t of getEnvToolsForDemoStack()) {
        tools.add(t);
      }
    }
    if (tools.size === 0) {
      tools.add('Apollo');
      tools.add('Clay');
      tools.add('Smartlead');
    }
    return [...tools];
  } catch (error) {
    console.error('Error getting active tools:', error);
    return ['Apollo', 'Clay', 'Smartlead', 'Hunter', 'Brevo'];
  }
}

/**
 * Helper function to get client ID for an operator
 */
async function getClientIdForOperator(operatorId: string): Promise<string | null> {
  try {
    // For now, get the first client associated with this operator
    // In a real app, this would be more sophisticated (maybe from request context)
    const client = await prisma.client.findFirst({
      where: {
        created_by_operator_id: operatorId
      },
      select: {
        id: true
      }
    });

    return client?.id || null;

  } catch (error) {
    console.error('Error getting client ID:', error);
    return null;
  }
}

/**
 * Helper to save canvas workflow structure (nodes and edges)
 */



import { findToolAccount } from '../ai/pipeline/ensure-tool-accounts';
import { ApolloService } from '../services/apollo.service';

/**
 * POST /api/campaigns/draft
 * Creates a real, persisted draft campaign up front, server-side, so the
 * builder wizard has one stable id for the whole session instead of
 * generating a random UUID client-side (which orphaned leads on a campaign
 * the compiler never actually created). Owned by the caller from the start.
 */
router.post('/draft', async (req: Request, res: Response) => {
  try {
    const operatorId = req.user!.id;
    const { clientId: requestedClientId } = req.body as { clientId?: string };

    let clientId = requestedClientId;
    if (clientId) {
      const ownedClient = await prisma.client.findFirst({
        where: { id: clientId, created_by_operator_id: operatorId },
        select: { id: true }
      });
      if (!ownedClient) {
        return res.status(400).json({ success: false, error: 'Selected client not found for this operator' });
      }
    } else {
      clientId = (await getClientIdForOperator(operatorId)) || undefined;
    }

    if (!clientId) {
      return res.status(400).json({ success: false, error: 'No client found for this operator' });
    }

    const campaign = await prisma.campaign.create({
      data: {
        client_id: clientId,
        name: 'Untitled Draft',
        created_by_operator_id: operatorId,
        status: 'draft'
      }
    });

    res.status(201).json({ success: true, campaignId: campaign.id });
  } catch (error) {
    console.error('Create draft campaign error:', error);
    res.status(500).json({ success: false, error: 'Failed to create draft campaign' });
  }
});

/**
 * PATCH /api/campaigns/:id/draft
 * Lightweight save for "Save Draft" — persists builder state without
 * running the LLM compiler (unlike POST /plan). Previously this button only
 * navigated away; nothing was ever saved.
 */
router.patch('/:id/draft', async (req: Request, res: Response) => {
  try {
    const operatorId = req.user!.id;
    const { id } = req.params;
    const { name, builderConfig } = req.body as { name?: string; builderConfig?: Record<string, unknown> };

    const campaign = await prisma.campaign.findFirst({
      where: { id, created_by_operator_id: operatorId }
    });
    if (!campaign) {
      return res.status(404).json({ success: false, error: 'Campaign not found' });
    }
    if (campaign.status !== 'draft') {
      return res.status(400).json({ success: false, error: 'Only draft campaigns can be saved this way' });
    }

    const updated = await prisma.campaign.update({
      where: { id },
      data: {
        ...(name ? { name } : {}),
        ...(builderConfig ? { builder_config: builderConfig as any } : {})
      }
    });

    res.json({ success: true, campaignId: updated.id });
  } catch (error) {
    console.error('Save draft campaign error:', error);
    res.status(500).json({ success: false, error: 'Failed to save draft' });
  }
});

/** Confirms the campaign exists and belongs to the requesting operator. */
async function assertCampaignOwnership(campaignId: string, operatorId: string): Promise<boolean> {
  const campaign = await prisma.campaign.findFirst({
    where: { id: campaignId, created_by_operator_id: operatorId },
    select: { id: true }
  });
  return !!campaign;
}

router.post('/:campaignId/leads/import/apollo', async (req: Request, res: Response) => {
  const { campaignId } = req.params;
  const { clientAccountId, filters } = req.body;
  if (!clientAccountId || !filters) {
    res.status(400).json({ success: false, error: 'clientAccountId and filters are required' });
    return;
  }

  try {
    const operatorId = req.user!.id;
    const owned = await assertCampaignOwnership(campaignId, operatorId);
    if (!owned) {
      res.status(404).json({ success: false, error: 'Campaign not found' });
      return;
    }

    const apolloService = new ApolloService();
    const { leads, fallback } = await apolloService.importLeads(campaignId, clientAccountId, filters);
    res.status(201).json({ success: true, count: leads.length, leads, fallback });
  } catch (error: any) {
    console.error('Import Apollo leads error:', error);
    res.status(500).json({ success: false, error: error.message || 'Failed to import leads' });
  }
});

router.post('/:campaignId/leads/apollo/search', async (req: Request, res: Response) => {
  const { clientAccountId, filters } = req.body;
  if (!clientAccountId || !filters) {
    res.status(400).json({ success: false, error: 'clientAccountId and filters are required' });
    return;
  }

  try {
    const apolloService = new ApolloService();
    const results = await apolloService.searchPeople(clientAccountId, filters);
    const people = results.people || results.contacts || (Array.isArray(results) ? results : []);
    const normalized = people.map((p: any) => apolloService.normalizeLead(p));
    res.json({ success: true, results: normalized, fallback: !!results.fallback });
  } catch (error: any) {
    console.error('Apollo search people error:', error);
    res.status(500).json({ success: false, error: error.message || 'Failed to search people' });
  }
});

router.post('/:campaignId/leads/dedup', async (req: Request, res: Response) => {
  const { campaignId } = req.params;
  const operatorId = req.user!.id;
  const owned = await assertCampaignOwnership(campaignId, operatorId);
  if (!owned) {
    res.status(404).json({ success: false, error: 'Campaign not found' });
    return;
  }
  try {
    const leads = await prisma.lead.findMany({
      where: { campaign_id: campaignId },
      orderBy: { created_at: 'asc' }
    });

    const uniqueLeads = new Map<string, any>();
    const duplicatesToDelete: string[] = [];

    for (const lead of leads) {
      let isDuplicate = false;
      
      if (lead.email) {
        const key = `email_${lead.email.toLowerCase()}`;
        if (uniqueLeads.has(key)) {
          isDuplicate = true;
        } else {
          uniqueLeads.set(key, lead);
        }
      }

      if (!isDuplicate && lead.linkedin_url) {
        const key = `li_${lead.linkedin_url.toLowerCase()}`;
        if (uniqueLeads.has(key)) {
          isDuplicate = true;
        } else {
          uniqueLeads.set(key, lead);
        }
      }

      const externalId = (lead.enrichment_data as any)?.externalId;
      if (!isDuplicate && externalId) {
        const key = `ext_${externalId}`;
        if (uniqueLeads.has(key)) {
          isDuplicate = true;
        } else {
          uniqueLeads.set(key, lead);
        }
      }

      if (isDuplicate) {
        duplicatesToDelete.push(lead.id);
      }
    }

    if (duplicatesToDelete.length > 0) {
      await prisma.lead.deleteMany({
        where: {
          id: { in: duplicatesToDelete }
        }
      });
    }

    const remainingLeads = await prisma.lead.findMany({
      where: { campaign_id: campaignId },
      orderBy: { created_at: 'desc' }
    });

    res.json({
      success: true,
      removedCount: duplicatesToDelete.length,
      leads: remainingLeads
    });
  } catch (error: any) {
    console.error('Deduplicate leads error:', error);
    res.status(500).json({ success: false, error: error.message || 'Failed to deduplicate leads' });
  }
});

router.post('/:campaignId/leads/enrich', async (req: Request, res: Response) => {
  const { campaignId } = req.params;
  const { leadIds, tool } = req.body;
  if (!leadIds || !Array.isArray(leadIds) || !tool) {
    res.status(400).json({ success: false, error: 'leadIds array and tool are required' });
    return;
  }

  const operatorId = req.user!.id;
  const owned = await assertCampaignOwnership(campaignId, operatorId);
  if (!owned) {
    res.status(404).json({ success: false, error: 'Campaign not found' });
    return;
  }

  try {
    const leads = await prisma.lead.findMany({
      where: { id: { in: leadIds }, campaign_id: campaignId }
    });

    const enrichedLeads = [];
    for (const lead of leads) {
      const mockEnrichedData = {
        ...(lead.enrichment_data as any || {}),
        enrichedBy: tool,
        enrichedAt: new Date().toISOString(),
        emailStatus: 'verified',
        phone: (lead.enrichment_data as any)?.phone || '+1 555-0199',
        linkedinUrl: lead.linkedin_url || `https://linkedin.com/in/${lead.first_name?.toLowerCase()}-${lead.last_name?.toLowerCase()}`
      };

      const updated = await prisma.lead.update({
        where: { id: lead.id },
        data: {
          enriched: true,
          status: 'verified',
          linkedin_url: mockEnrichedData.linkedinUrl,
          enrichment_data: mockEnrichedData
        }
      });
      enrichedLeads.push(updated);
    }

    res.json({ success: true, leads: enrichedLeads });
  } catch (error: any) {
    console.error('Enrich leads error:', error);
    res.status(500).json({ success: false, error: error.message || 'Failed to enrich leads' });
  }
});

export default router;