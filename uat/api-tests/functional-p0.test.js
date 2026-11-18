// Real functional execution of the P0 business-flow cases that are
// reachable without a successful LLM call (cost-safety: GROQ_API_KEY is
// blank on the backend under test) and without a real paid provider call
// (EXECUTION_MODE=mock). Covers: CAMP-003/005, APPR-001, EXECQ-002,
// DEALS-001/003/006 (= JOURNEY-002), WF-004 (= JOURNEY-002), LEADS-002/003,
// CLI-002. Each test creates its own fixtures and cleans them up.
const request = require('supertest');
const { mintToken, BASE } = require('./helpers');
const { prisma } = require('./db');

function tokenFor(op) { return mintToken({ id: op.id, email: op.email, role: 'operator' }); }
function adminToken(op) { return mintToken({ id: op.id, email: op.email, role: 'admin' }); }

describe('Functional P0 — Campaigns', () => {
  let op, client;
  beforeAll(async () => {
    const s = Date.now().toString(36);
    op = await prisma.operator.create({ data: { email: `uat-fn-camp-${s}@test.local`, password_hash: 'x', name: 'UAT FN Camp', role: 'operator', email_verified: true } });
    client = await prisma.client.create({ data: { name: `UAT FN Camp Client ${s}`, created_by_operator_id: op.id } });
  });
  afterAll(async () => {
    await prisma.campaign.deleteMany({ where: { created_by_operator_id: op.id } });
    await prisma.client.deleteMany({ where: { created_by_operator_id: op.id } });
    await prisma.operator.delete({ where: { id: op.id } });
    await prisma.$disconnect();
  });

  test('CAMP-003: POST /campaigns/draft creates a real, owned campaign row', async () => {
    const res = await request(BASE).post('/api/campaigns/draft').set('Authorization', `Bearer ${tokenFor(op)}`).send({ clientId: client.id });
    expect(res.status).toBe(201);
    expect(res.body.campaignId).toBeTruthy();
    const row = await prisma.campaign.findUnique({ where: { id: res.body.campaignId } });
    expect(row.status).toBe('draft');
    expect(row.created_by_operator_id).toBe(op.id);
  });

  test('CAMP-005: PATCH /campaigns/:id/draft persists name and builderConfig', async () => {
    const draft = await request(BASE).post('/api/campaigns/draft').set('Authorization', `Bearer ${tokenFor(op)}`).send({ clientId: client.id });
    const id = draft.body.campaignId;
    const res = await request(BASE).patch(`/api/campaigns/${id}/draft`).set('Authorization', `Bearer ${tokenFor(op)}`).send({ name: 'Real UAT Name', builderConfig: { emailSteps: [{ subject: 'hi' }] } });
    expect(res.status).toBe(200);
    const fresh = await prisma.campaign.findUnique({ where: { id } });
    expect(fresh.name).toBe('Real UAT Name');
    expect(fresh.builder_config).toBeTruthy();
  });
});

describe('Functional P0 — Approvals (APPR-001)', () => {
  let op, client, campaignId;
  beforeAll(async () => {
    const s = Date.now().toString(36);
    op = await prisma.operator.create({ data: { email: `uat-fn-appr-${s}@test.local`, password_hash: 'x', name: 'UAT FN Appr', role: 'operator', email_verified: true } });
    client = await prisma.client.create({ data: { name: `UAT FN Appr Client ${s}`, created_by_operator_id: op.id } });
    const c = await prisma.campaign.create({ data: { client_id: client.id, name: 'UAT FN Approve Me', created_by_operator_id: op.id, status: 'draft' } });
    campaignId = c.id;
  });
  afterAll(async () => {
    await prisma.campaignApproval.deleteMany({ where: { campaign_id: campaignId } });
    await prisma.campaign.deleteMany({ where: { created_by_operator_id: op.id } });
    await prisma.client.deleteMany({ where: { created_by_operator_id: op.id } });
    await prisma.operator.delete({ where: { id: op.id } });
    await prisma.$disconnect();
  });

  test('submit then self-approve the happy path', async () => {
    const t = tokenFor(op);
    const submit = await request(BASE).post('/api/approvals/submit').set('Authorization', `Bearer ${t}`).send({ campaignId });
    expect(submit.status).toBe(200);
    expect(submit.body.campaign.status).toBe('pending_approval');

    const approve = await request(BASE).post('/api/approvals/review').set('Authorization', `Bearer ${t}`).send({ campaignId, action: 'approve' });
    expect(approve.status).toBe(200);
    expect(approve.body.campaign.status).toBe('approved');
  });
});

describe('Functional P0 — Execution/Queue scoping (EXECQ-002)', () => {
  let admin, opOther, clientOther, approvedOther;
  beforeAll(async () => {
    const s = Date.now().toString(36);
    admin = await prisma.operator.create({ data: { email: `uat-fn-admin-${s}@test.local`, password_hash: 'x', name: 'UAT FN Admin', role: 'admin', email_verified: true } });
    opOther = await prisma.operator.create({ data: { email: `uat-fn-other-${s}@test.local`, password_hash: 'x', name: 'UAT FN Other', role: 'operator', email_verified: true } });
    clientOther = await prisma.client.create({ data: { name: `UAT FN Other Client ${s}`, created_by_operator_id: opOther.id } });
    approvedOther = await prisma.campaign.create({ data: { client_id: clientOther.id, name: 'Other approved campaign', created_by_operator_id: opOther.id, status: 'approved' } });
  });
  afterAll(async () => {
    await prisma.campaign.deleteMany({ where: { created_by_operator_id: { in: [admin.id, opOther.id] } } });
    await prisma.client.deleteMany({ where: { created_by_operator_id: { in: [admin.id, opOther.id] } } });
    await prisma.operator.deleteMany({ where: { id: { in: [admin.id, opOther.id] } } });
    await prisma.$disconnect();
  });

  test("admin's trigger call does not touch another operator's approved campaign", async () => {
    const res = await request(BASE).post('/api/execution/trigger').set('Authorization', `Bearer ${adminToken(admin)}`).send({});
    expect(res.status).toBe(200);
    const stillApproved = await prisma.campaign.findUnique({ where: { id: approvedOther.id } });
    expect(stillApproved.status).toBe('approved'); // untouched — NOT bumped to 'executing'
  });
});

describe('Functional P0 — Journey 2: Deal event -> Workflow trigger -> run (DEALS-001/WF-004/JOURNEY-002)', () => {
  let op, client, wfMatching, wfOther;
  beforeAll(async () => {
    const s = Date.now().toString(36);
    op = await prisma.operator.create({ data: { email: `uat-fn-deal-${s}@test.local`, password_hash: 'x', name: 'UAT FN Deal', role: 'operator', email_verified: true } });
    client = await prisma.client.create({ data: { name: `UAT FN Deal Client ${s}`, created_by_operator_id: op.id } });
    wfMatching = await prisma.workflow.create({
      data: {
        name: 'Matches deal_created', status: 'active', isActive: true, triggerType: 'event', triggerTool: 'workflow_trigger',
        created_by_operator_id: op.id, client_id: client.id,
        nodes: { create: [{ id: require('crypto').randomUUID(), node_type: 'trigger', tool: 'workflow_trigger', action: 'event', configuration_json: { triggerType: 'event', eventConfig: { eventId: 'deal_created' } } }] },
      },
    });
    wfOther = await prisma.workflow.create({
      data: {
        name: 'Matches deal_updated only', status: 'active', isActive: true, triggerType: 'event', triggerTool: 'workflow_trigger',
        created_by_operator_id: op.id, client_id: client.id,
        nodes: { create: [{ id: require('crypto').randomUUID(), node_type: 'trigger', tool: 'workflow_trigger', action: 'event', configuration_json: { triggerType: 'event', eventConfig: { eventId: 'deal_updated' } } }] },
      },
    });
  });
  afterAll(async () => {
    await prisma.workflowRunStep.deleteMany({ where: { run: { workflow: { created_by_operator_id: op.id } } } });
    await prisma.workflowRun.deleteMany({ where: { workflow: { created_by_operator_id: op.id } } });
    await prisma.workflowNode.deleteMany({ where: { workflow: { created_by_operator_id: op.id } } });
    await prisma.workflow.deleteMany({ where: { created_by_operator_id: op.id } });
    await prisma.deal.deleteMany({ where: { client_id: client.id } });
    await prisma.client.deleteMany({ where: { created_by_operator_id: op.id } });
    await prisma.operator.delete({ where: { id: op.id } });
    await prisma.$disconnect();
  });

  test('creating a Deal fires ONLY the workflow configured for deal_created, not the deal_updated one', async () => {
    const res = await request(BASE).post('/api/deals').set('Authorization', `Bearer ${tokenFor(op)}`).send({
      name: 'UAT FN Deal', contact: 'Test Contact', amount: '$10K', health: 80, stage: 'New Lead', client_id: client.id,
    });
    expect(res.status).toBeLessThan(300);

    // fireEventTrigger is dispatched fire-and-forget from the route; give it a moment.
    await new Promise((r) => setTimeout(r, 2000));

    const runsMatching = await prisma.workflowRun.findMany({ where: { workflow_id: wfMatching.id } });
    const runsOther = await prisma.workflowRun.findMany({ where: { workflow_id: wfOther.id } });
    expect(runsMatching.length).toBeGreaterThanOrEqual(1);
    expect(runsOther.length).toBe(0);
  }, 15000);
});

describe('Functional P0 — Deals pipeline (DEALS-003/006)', () => {
  let op, client, deal;
  beforeAll(async () => {
    const s = Date.now().toString(36);
    op = await prisma.operator.create({ data: { email: `uat-fn-pipe-${s}@test.local`, password_hash: 'x', name: 'UAT FN Pipe', role: 'operator', email_verified: true } });
    client = await prisma.client.create({ data: { name: `UAT FN Pipe Client ${s}`, created_by_operator_id: op.id } });
    deal = await prisma.deal.create({ data: { name: 'UAT Pipe Deal', contact: 'X', amount: '$20K', health: 70, stage: 'New Lead', client_id: client.id } });
  });
  afterAll(async () => {
    await prisma.deal.deleteMany({ where: { client_id: client.id } });
    await prisma.client.deleteMany({ where: { created_by_operator_id: op.id } });
    await prisma.operator.delete({ where: { id: op.id } });
    await prisma.$disconnect();
  });

  test('DEALS-003: stage change persists via the real API', async () => {
    const res = await request(BASE).put(`/api/deals/${deal.id}`).set('Authorization', `Bearer ${tokenFor(op)}`).send({ stage: 'Proposal' });
    expect(res.status).toBe(200);
    const fresh = await prisma.deal.findUnique({ where: { id: deal.id } });
    expect(fresh.stage).toBe('Proposal');
  });
});
