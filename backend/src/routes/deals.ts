import { Router, Request, Response } from 'express';
import { prisma } from '../lib/prisma';
import { requireAuth } from '../middleware/auth';
import { fireEventTrigger } from '../services/trigger-dispatch';

const router = Router();
router.use(requireAuth);

router.get('/', async (req: Request, res: Response) => {
  try {
    const operatorId = req.user!.id;
    let { clientId } = req.query;

    if (!clientId) {
      const client = await prisma.client.findFirst({
        where: { created_by_operator_id: operatorId },
        select: { id: true },
      });
      if (!client) {
        return res.json({ success: true, deals: [] });
      }
      clientId = client.id;
    }

    const deals = await prisma.deal.findMany({
      where: { client_id: clientId as string },
      orderBy: { created_at: 'desc' }
    });

    res.json({ success: true, deals });
  } catch (error) {
    console.error('Fetch deals error:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch deals' });
  }
});

router.post('/', async (req: Request, res: Response) => {
  try {
    const operatorId = req.user!.id;
    const { name, contact, company, amount, health, stage, campaignId, ownerOperatorId, estimatedCloseDate, auto, avatar, clientId } = req.body;

    if (!name || !contact || !amount || !stage) {
      return res.status(400).json({ success: false, error: 'Missing required fields: name, contact, amount, stage' });
    }

    let targetClientId = clientId;
    if (!targetClientId) {
      const client = await prisma.client.findFirst({
        where: { created_by_operator_id: operatorId },
        select: { id: true },
      });
      if (!client) {
        return res.status(400).json({ success: false, error: 'No client node established for this operator.' });
      }
      targetClientId = client.id;
    }

    if (campaignId) {
      const campaign = await prisma.campaign.findFirst({ where: { id: campaignId, client_id: targetClientId }, select: { id: true } });
      if (!campaign) {
        return res.status(400).json({ success: false, error: 'Campaign not found for this client.' });
      }
    }

    const deal = await prisma.deal.create({
      data: {
        name,
        contact,
        company: company || undefined,
        amount,
        health: health ? parseInt(health, 10) : 80,
        stage,
        campaign_id: campaignId || undefined,
        owner_operator_id: ownerOperatorId || undefined,
        estimated_close_date: estimatedCloseDate ? new Date(estimatedCloseDate) : undefined,
        auto: auto !== undefined ? Boolean(auto) : true,
        avatar: avatar || (contact ? contact.charAt(0) : 'D'),
        client_id: targetClientId,
      }
    });

    res.status(201).json({ success: true, deal });

    fireEventTrigger(targetClientId, 'deal_created', { deal }).catch((err) =>
      console.error('[deals] deal_created trigger dispatch failed:', err)
    );
  } catch (error) {
    console.error('Create deal error:', error);
    res.status(500).json({ success: false, error: 'Failed to create deal' });
  }
});

router.put('/:id', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { stage, health, auto, name, contact, company, amount, campaignId, ownerOperatorId, estimatedCloseDate } = req.body;

    // DEF-013: this had NO ownership check at all — unlike every other
    // mutating route in the app, any authenticated operator could update
    // any other tenant's deal just by knowing/guessing its id.
    const existing = await prisma.deal.findFirst({
      where: { id, client: { created_by_operator_id: req.user!.id } },
      select: { client_id: true },
    });
    if (!existing) {
      return res.status(404).json({ success: false, error: 'Deal not found' });
    }

    if (campaignId) {
      const campaign = await prisma.campaign.findFirst({ where: { id: campaignId, client_id: existing.client_id }, select: { id: true } });
      if (!campaign) {
        return res.status(400).json({ success: false, error: 'Campaign not found for this client.' });
      }
    }

    const deal = await prisma.deal.update({
      where: { id },
      data: {
        stage: stage || undefined,
        health: health !== undefined ? parseInt(health, 10) : undefined,
        auto: auto !== undefined ? Boolean(auto) : undefined,
        name: name || undefined,
        contact: contact || undefined,
        company: company !== undefined ? (company || null) : undefined,
        amount: amount || undefined,
        campaign_id: campaignId !== undefined ? (campaignId || null) : undefined,
        owner_operator_id: ownerOperatorId || undefined,
        estimated_close_date: estimatedCloseDate !== undefined ? (estimatedCloseDate ? new Date(estimatedCloseDate) : null) : undefined,
      }
    });

    res.json({ success: true, deal });

    fireEventTrigger(deal.client_id, 'deal_updated', { deal }).catch((err) =>
      console.error('[deals] deal_updated trigger dispatch failed:', err)
    );
  } catch (error: any) {
    if (error.code === 'P2025') {
      return res.status(404).json({ success: false, error: 'Deal not found' });
    }
    console.error('Update deal error:', error);
    res.status(500).json({ success: false, error: 'Failed to update deal' });
  }
});

export default router;
