import { Request, Response, NextFunction } from 'express';
import { prisma } from '../lib/prisma';

/**
 * Confirms req.params.clientId belongs to the authenticated operator before
 * letting the request reach any route defined after this middleware. Must
 * run after requireAuth. Mount with a path pattern that includes :clientId,
 * e.g. router.use('/:clientId', requireClientOwnership), so Express
 * populates req.params.clientId before this runs.
 */
export async function requireClientOwnership(req: Request, res: Response, next: NextFunction): Promise<void> {
  const clientId = req.params.clientId;
  if (!clientId) {
    res.status(400).json({ success: false, error: 'clientId is required' });
    return;
  }
  const owned = await prisma.client.findFirst({
    where: { id: clientId, created_by_operator_id: req.user!.id },
    select: { id: true },
  });
  if (!owned) {
    res.status(404).json({ success: false, error: 'Client not found' });
    return;
  }
  next();
}
