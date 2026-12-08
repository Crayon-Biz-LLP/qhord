import { prisma } from './prisma';

const defaultNotifications = [
  { id: 'replies', label: 'New replies', email: true, slack: true, inapp: true },
  { id: 'meeting', label: 'Meeting booked', email: true, slack: true, inapp: true },
  { id: 'errors', label: 'Campaign errors', email: true, slack: true, inapp: true },
  { id: 'deliverability', label: 'Low deliverability', email: true, slack: true, inapp: false },
  { id: 'intent', label: 'High intent leads', email: false, slack: true, inapp: true },
  { id: 'enrichment', label: 'Enrichment complete', email: false, slack: true, inapp: false },
  { id: 'weekly', label: 'Weekly digest', email: true, slack: false, inapp: false },
];

/** Ensures operator has workspace + settings rows (for users created before merge). */
export async function ensureOperatorBootstrap(operatorId: string) {
  let operator = await prisma.operator.findUnique({
    where: { id: operatorId },
    include: { workspace: true, settings: true },
  });

  if (!operator) {
    return null;
  }

  if (!operator.settings) {
    operator = await prisma.operator.update({
      where: { id: operatorId },
      data: {
        settings: {
          create: { notifications: defaultNotifications },
        },
      },
      include: { workspace: true, settings: true },
    });
  }

  if (!operator.workspace) {
    // DEF-019: this used to fall back to prisma.workspace.findFirst() —
    // whatever workspace happened to be first in the table, with ZERO
    // relation to this operator — and silently merge them into it,
    // leaking that workspace's real team roster via GET /api/settings.
    // Every workspace-less operator now always gets a fresh workspace of
    // their own, the same way the Google OAuth signup path already does.
    operator = await prisma.operator.update({
      where: { id: operatorId },
      data: {
        workspace: {
          create: {
            name: `${operator.name}'s Workspace`,
            domain: operator.email.split('@')[1] || 'company.com',
          },
        },
      },
      include: { workspace: true, settings: true },
    });
  }

  return operator;
}
