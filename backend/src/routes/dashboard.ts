import { Router, Request, Response } from 'express';
import { prisma } from '../lib/prisma';
import { requireAuth } from '../middleware/auth';

const router = Router();

// This route previously had no auth at all — harmless only because
// index.ts's /api mount order (DEF-020) meant ai-metrics.ts's identically
// pathed /dashboard/metrics always answered first, making this dead code
// (DEF-005). Fixing DEF-020 makes this route reachable for the first time,
// so it needs its own real auth now — without this it would 500 on every
// call (req.user!.id on an unset req.user). This also fixes a real,
// previously-hidden product bug: frontend/src/app/dashboard/page.tsx only
// ever reads dashboardMetrics.totalLeads, a field ai-metrics.ts's shape
// never had — the real lead count has never actually displayed until now.
router.get('/metrics', requireAuth, async (req: Request, res: Response) => {
  try {
    const operatorId = req.user!.id;
    const client = await prisma.client.findFirst({
      where: { created_by_operator_id: operatorId },
      select: { id: true },
    });

    if (!client) {
      return res.json({ success: true, metrics: { activeCampaigns: '0', totalMeetings: '0', totalEmails: '0', totalCampaigns: '0', totalLeads: '0' } });
    }

    const [campaigns, executions, leads] = await Promise.all([
      prisma.campaign.findMany({ where: { client_id: client.id, status: { not: 'workflow_template' } }, select: { status: true } }),
      prisma.execution.findMany({ where: { client_id: client.id }, select: { action: true } }),
      prisma.lead.count({ where: { client_id: client.id } }),
    ]);

    const activeCampaigns = campaigns.filter(c => c.status === 'approved' || c.status === 'executing').length;
    const totalCampaigns = campaigns.length;
    const totalEmails = executions.filter(e => e.action === 'send_campaign_now' || e.action === 'send_transactional').length;

    res.json({
      success: true,
      metrics: {
        activeCampaigns: String(activeCampaigns),
        totalMeetings: '0',
        totalEmails: String(totalEmails),
        totalCampaigns: String(totalCampaigns),
        totalLeads: String(leads),
      },
    });
  } catch (error) {
    console.error('Dashboard metrics error:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch metrics' });
  }
});

export default router;
