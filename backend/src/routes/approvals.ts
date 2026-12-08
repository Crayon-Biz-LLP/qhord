import { Router, Request, Response } from 'express';
import { prisma } from '../lib/prisma';
import { requireAuth } from '../middleware/auth';

const router = Router();

// Apply authentication to all routes
router.use(requireAuth);

interface CampaignApprovalRequest {
  campaignId: string;
  action: 'approve' | 'reject';
  comments?: string;
}

interface CampaignSubmissionRequest {
  campaignId: string;
}

/**
 * POST /api/approvals/submit
 * Submit a campaign for approval
 */
router.post('/submit', async (req: Request, res: Response) => {
  try {
    const { campaignId } = req.body as CampaignSubmissionRequest;
    const operatorId = req.user!.id;

    const campaign = await prisma.campaign.findFirst({
      where: {
        id: campaignId,
        created_by_operator_id: operatorId,
        status: { not: 'workflow_template' }
      }
    });

    if (!campaign) {
      return res.status(404).json({ error: 'Campaign not found' });
    }

    if (campaign.status !== 'draft') {
      return res.status(400).json({ error: 'Campaign can only be submitted from draft status' });
    }

    // Move to pending_approval — this only requests approval. Execution is
    // triggered from /review, once someone actually approves it.
    const updatedCampaign = await prisma.campaign.update({
      where: { id: campaignId },
      data: {
        status: 'pending_approval',
        submitted_by_operator_id: operatorId,
        submitted_at: new Date()
      }
    } as any);

    // A re-submission after editing shouldn't leave a stale pending approval
    // record from before the edit sitting around alongside the new one.
    await prisma.campaignApproval.updateMany({
      where: { campaign_id: campaignId, status: 'pending' },
      data: { status: 'superseded' }
    } as any);

    const approval = await prisma.campaignApproval.create({
      data: {
        campaign_id: campaignId,
        requested_by_operator_id: operatorId,
        status: 'pending'
      }
    } as any);

    res.json({
      success: true,
      campaign: updatedCampaign,
      approval
    });

  } catch (error) {
    console.error('Submit campaign error:', error);
    res.status(500).json({ error: 'Failed to submit campaign for approval' });
  }
});

/**
 * POST /api/approvals/review
 * Approve or reject a campaign
 */
router.post('/review', async (req: Request, res: Response) => {
  try {
    const { campaignId, action, comments } = req.body as CampaignApprovalRequest;
    const operatorId = req.user!.id;
    const isAdmin = req.user!.role === 'admin';

    // A regular operator can only review their own campaigns (today's
    // behavior — effectively self-approval). An admin is the actual
    // approver role: they can see and act on anyone's pending campaign.
    const campaign = await prisma.campaign.findFirst({
      where: {
        id: campaignId,
        ...(isAdmin ? {} : { created_by_operator_id: operatorId }),
        status: { not: 'workflow_template' }
      }
    });

    if (!campaign) {
      return res.status(404).json({ error: 'Campaign not found' });
    }

    if (campaign.status !== 'pending_approval') {
      return res.status(400).json({ error: 'Campaign is not pending approval' });
    }

    // Get the existing approval record
    console.log('🔍 Looking for approval record for campaign:', campaignId);
    const approval = await prisma.campaignApproval.findFirst({
      where: {
        campaign_id: campaignId,
        status: 'pending'
      }
    });

    if (!approval) {
      console.log('❌ No approval record found');
      return res.status(404).json({ error: 'Approval request not found' });
    }

    console.log('✅ Approval record found:', approval.id);

    let updatedCampaign;
    const updateData: any = {};

    if (action === 'approve') {
      // Approve the campaign
      updateData.status = 'approved';
      updateData.approved_by_operator_id = operatorId;
      updateData.approved_at = new Date();

      updatedCampaign = await prisma.campaign.update({
        where: { id: campaignId },
        data: updateData
      } as any);

      // Update approval record
      await prisma.campaignApproval.update({
        where: { id: approval.id },
        data: {
          status: 'approved',
          approved_by_operator_id: operatorId,
          comments
        }
      } as any);

      // Queue only THIS campaign — not every approved campaign platform-wide.
      console.log(`🚀 Campaign approved, triggering execution: ${campaignId}`);
      const { ExecutionQueue } = await import('../services/execution.queue');
      const executionQueue = new ExecutionQueue();

      setTimeout(async () => {
        try {
          await executionQueue.triggerApprovedCampaigns({ campaignId });
        } catch (error) {
          console.error('❌ Failed to trigger campaign execution:', error);
        }
      }, 1000);

      console.log('✅ Execution triggered in background');
    } else if (action === 'reject') {
      // Reject the campaign
      updateData.status = 'rejected';
      updateData.rejection_reason = comments;

      updatedCampaign = await prisma.campaign.update({
        where: { id: campaignId },
        data: updateData
      } as any);

      // Update approval record
      await prisma.campaignApproval.update({
        where: { id: approval.id },
        data: {
          status: 'rejected',
          comments
        }
      } as any);
    }

    res.json({
      success: true,
      campaign: updatedCampaign,
      approval
    });

  } catch (error) {
    console.error('Review campaign error:', error);
    console.error('Error details:', error instanceof Error ? error.message : 'Unknown error');
    res.status(500).json({ error: `Failed to review campaign: ${error instanceof Error ? error.message : 'Unknown error'}` });
  }
});

/**
 * GET /api/approvals/pending
 * Get all campaigns pending approval
 */
router.get('/pending', async (req: Request, res: Response) => {
  try {
    const operatorId = req.user!.id;
    const isAdmin = req.user!.role === 'admin';

    // Admins (the approver role) see every pending campaign so a different
    // person than the submitter can actually review it. A regular operator
    // only ever sees their own — same as before.
    const pendingCampaigns = await prisma.campaign.findMany({
      where: {
        status: 'pending_approval',
        ...(isAdmin ? {} : { created_by_operator_id: operatorId })
      } as any,
      include: {
        client: true as any,
        created_by_operator: {
          select: {
            id: true,
            name: true,
            email: true
          }
        } as any,
        approvals: {
          where: {
            status: 'pending'
          },
          include: {
            requested_by_operator: {
              select: {
                id: true,
                name: true,
                email: true
              }
            }
          }
        } as any,
        _count: {
          select: {
            steps: true
          }
        } as any
      } as any,
      orderBy: {
        created_at: 'desc'
      } as any
    });

    res.json({
      success: true,
      campaigns: pendingCampaigns.map(campaign => ({
        id: campaign.id,
        name: campaign.name,
        description: campaign.description,
        client: campaign.client,
        estimated_cost: campaign.estimated_cost,
        estimated_duration: campaign.estimated_duration,
        step_count: (campaign as any)._count?.steps ?? 0,
        created_by: campaign.created_by_operator,
        submitted_by: (campaign as any).approvals?.[0]?.requested_by_operator ?? null,
        submitted_at: (campaign as any).submitted_at || campaign.created_at,
        manifest: campaign.manifest
      }))
    });

  } catch (error) {
    console.error('Get pending campaigns error:', error);
    res.status(500).json({ error: 'Failed to get pending campaigns' });
  }
});

/**
 * GET /api/approvals/history
 * Get approval history for a campaign
 */
router.get('/history/:campaignId', async (req: Request, res: Response) => {
  try {
    const { campaignId } = req.params;
    const operatorId = req.user!.id;
    const isAdmin = req.user!.role === 'admin';

    // DEF-014: this had no ownership check at all — any authenticated
    // operator could read any other tenant's approval history, including
    // the requester/approver's real name and email. Same owner-or-admin
    // rule /review already uses (admin is the platform-wide approver role).
    const campaign = await prisma.campaign.findFirst({
      where: { id: campaignId, ...(isAdmin ? {} : { created_by_operator_id: operatorId }) },
      select: { id: true }
    });
    if (!campaign) {
      return res.status(404).json({ error: 'Campaign not found' });
    }

    const approvals = await prisma.campaignApproval.findMany({
      where: {
        campaign_id: campaignId
      },
      include: {
        requested_by_operator: {
          select: {
            id: true,
            name: true,
            email: true
          }
        },
        approved_by_operator: {
          select: {
            id: true,
            name: true,
            email: true
          }
        }
      },
      orderBy: {
        created_at: 'desc'
      }
    });

    res.json({
      success: true,
      approvals
    });

  } catch (error) {
    console.error('Get approval history error:', error);
    res.status(500).json({ error: 'Failed to get approval history' });
  }
});

export default router;
