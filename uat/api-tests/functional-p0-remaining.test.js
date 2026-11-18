// Remaining P0 business-flow cases not covered by functional-p0.test.js,
// run against the real backend (EXECUTION_MODE=mock, blank GROQ_API_KEY —
// same cost-safety rule as every other suite here). Each test creates its
// own fixtures and cleans them up in its own afterAll.
const request = require('supertest');
const { mintToken, BASE } = require('./helpers');
const { prisma } = require('./db');

function tokenFor(op, role) { return mintToken({ id: op.id, email: op.email, role: role || 'operator' }); }

describe('Functional P0 — APPR-005: approving a campaign queues ONLY that campaign', () => {
  let opA, clientA, campaignA, opB, clientB, campaignB;
  beforeAll(async () => {
    const s = Date.now().toString(36);
    opA = await prisma.operator.create({ data: { email: `uat-fn-appr5-a-${s}@test.local`, password_hash: 'x', name: 'UAT Appr5 A', role: 'operator', email_verified: true } });
    clientA = await prisma.client.create({ data: { name: `UAT Appr5 Client A ${s}`, created_by_operator_id: opA.id } });
    campaignA = await prisma.campaign.create({ data: { client_id: clientA.id, name: 'UAT Appr5 Campaign A', created_by_operator_id: opA.id, status: 'draft' } });

    opB = await prisma.operator.create({ data: { email: `uat-fn-appr5-b-${s}@test.local`, password_hash: 'x', name: 'UAT Appr5 B', role: 'operator', email_verified: true } });
    clientB = await prisma.client.create({ data: { name: `UAT Appr5 Client B ${s}`, created_by_operator_id: opB.id } });
    // Already approved BEFORE A's campaign is approved — if triggerApprovedCampaigns
    // weren't scoped to the one campaignId, a platform-wide sweep would also re-queue this one.
    campaignB = await prisma.campaign.create({ data: { client_id: clientB.id, name: 'UAT Appr5 Campaign B (already approved)', created_by_operator_id: opB.id, status: 'approved' } });
  });
  afterAll(async () => {
    await prisma.executionQueue.deleteMany({ where: { campaign_id: { in: [campaignA.id, campaignB.id] } } });
    await prisma.campaignApproval.deleteMany({ where: { campaign_id: { in: [campaignA.id, campaignB.id] } } });
    await prisma.campaign.deleteMany({ where: { created_by_operator_id: { in: [opA.id, opB.id] } } });
    await prisma.client.deleteMany({ where: { created_by_operator_id: { in: [opA.id, opB.id] } } });
    await prisma.operator.deleteMany({ where: { id: { in: [opA.id, opB.id] } } });
    await prisma.$disconnect();
  });

  test('approving A\'s campaign flips ONLY A\'s campaign to executing/queued, leaves B\'s untouched', async () => {
    const t = tokenFor(opA);
    const submit = await request(BASE).post('/api/approvals/submit').set('Authorization', `Bearer ${t}`).send({ campaignId: campaignA.id });
    expect(submit.status).toBe(200);

    const approve = await request(BASE).post('/api/approvals/review').set('Authorization', `Bearer ${t}`).send({ campaignId: campaignA.id, action: 'approve' });
    expect(approve.status).toBe(200);

    // approvals.ts fires executionQueue.triggerApprovedCampaigns({ campaignId })
    // from a setTimeout(1000) — give it time to actually run.
    await new Promise((r) => setTimeout(r, 3000));

    const freshA = await prisma.campaign.findUnique({ where: { id: campaignA.id } });
    const freshB = await prisma.campaign.findUnique({ where: { id: campaignB.id } });
    expect(['executing', 'completed', 'failed']).toContain(freshA.status); // A was actually picked up
    expect(freshB.status).toBe('approved'); // B, already-approved beforehand, was NOT swept in

    const queueA = await prisma.executionQueue.findUnique({ where: { campaign_id: campaignA.id } });
    const queueB = await prisma.executionQueue.findUnique({ where: { campaign_id: campaignB.id } });
    expect(queueA).not.toBeNull();
    expect(queueB).toBeNull(); // no queue record was ever created for B
  }, 15000);
});

describe('Functional P0 — BILL-002: payment-intent/checkout amounts are server-computed, never client-supplied (probed WITHOUT a real Stripe call)', () => {
  let op;
  beforeAll(async () => {
    const s = Date.now().toString(36);
    op = await prisma.operator.create({ data: { email: `uat-fn-bill2-${s}@test.local`, password_hash: 'x', name: 'UAT Bill2', role: 'operator', email_verified: true } });
  });
  afterAll(async () => {
    await prisma.operator.delete({ where: { id: op.id } });
    await prisma.$disconnect();
  });

  test('POST /api/subscription/create-payment-intent rejects a credits value outside the server\'s own CREDIT_PACKAGES map, before ever calling Stripe', async () => {
    // routes/subscription.ts: `const pkg = CREDIT_PACKAGES[credits]` — only
    // 5000/10000 are defined; anything else 400s at that lookup, never
    // reaching stripe.paymentIntents.create(). Confirms amount_cents always
    // comes from the server's own map (pkg.amount_cents), never the request
    // body, without making any real network call to Stripe to prove it.
    const res = await request(BASE).post('/api/subscription/create-payment-intent').set('Authorization', `Bearer ${tokenFor(op)}`).send({ credits: 1, amount: 1 });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/Invalid credits package/i);
  });

  test('POST /api/subscription/create-checkout-session rejects a plan outside the server\'s own PLAN_CHECKOUT map, before ever calling Stripe', async () => {
    const res = await request(BASE).post('/api/subscription/create-checkout-session').set('Authorization', `Bearer ${tokenFor(op)}`).send({ plan: 'free-for-everyone', amount: 1 });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/Invalid plan/i);
  });
});

describe('Functional P0 — DEALS-006 (light): deal amounts round-trip exactly as stored (full hand-computed pipeline-total check remains a UI-level manual case — amount is a free-text string, not a number, so there is no server-side total to assert against)', () => {
  let op, client, deals;
  beforeAll(async () => {
    const s = Date.now().toString(36);
    op = await prisma.operator.create({ data: { email: `uat-fn-deals6-${s}@test.local`, password_hash: 'x', name: 'UAT Deals6', role: 'operator', email_verified: true } });
    client = await prisma.client.create({ data: { name: `UAT Deals6 Client ${s}`, created_by_operator_id: op.id } });
    deals = await Promise.all([
      prisma.deal.create({ data: { name: 'Deal 1', contact: 'C1', amount: '$10K', health: 80, stage: 'New Lead', client_id: client.id } }),
      prisma.deal.create({ data: { name: 'Deal 2', contact: 'C2', amount: '$25K', health: 60, stage: 'Proposal', client_id: client.id } }),
      prisma.deal.create({ data: { name: 'Deal 3', contact: 'C3', amount: '$5K', health: 90, stage: 'New Lead', client_id: client.id } }),
    ]);
  });
  afterAll(async () => {
    await prisma.deal.deleteMany({ where: { client_id: client.id } });
    await prisma.client.deleteMany({ where: { created_by_operator_id: op.id } });
    await prisma.operator.delete({ where: { id: op.id } });
    await prisma.$disconnect();
  });

  test('GET /api/deals returns every seeded deal with its exact stored amount string, per stage', async () => {
    const res = await request(BASE).get(`/api/deals?clientId=${client.id}`).set('Authorization', `Bearer ${tokenFor(op)}`);
    expect(res.status).toBe(200);
    const byName = Object.fromEntries(res.body.deals.map((d) => [d.name, d]));
    expect(byName['Deal 1'].amount).toBe('$10K');
    expect(byName['Deal 1'].stage).toBe('New Lead');
    expect(byName['Deal 2'].amount).toBe('$25K');
    expect(byName['Deal 2'].stage).toBe('Proposal');
    expect(byName['Deal 3'].amount).toBe('$5K');
    const newLeadTotal = res.body.deals.filter((d) => d.stage === 'New Lead' && deals.some((x) => x.name === d.name)).length;
    expect(newLeadTotal).toBe(2); // Deal 1 + Deal 3
  });
});
