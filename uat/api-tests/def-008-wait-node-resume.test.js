// DEF-008: a workflow's 'wait' node (type=event, event=reply_received or
// email_opened) used to park forever — resumption was unimplemented, the
// run just stayed 'held'. This exercises the real, deployed fix end-to-end:
// a real signed Smartlead webhook resolves the sending mailbox -> client ->
// lead, then resumes ONLY that lead's parked wait node, atomically (safe
// against duplicate deliveries), plus the timeout fallback via the real
// recurring queue job.
const request = require('supertest');
const crypto = require('crypto');
const { mintToken, BASE } = require('./helpers');
const { prisma } = require('./db');

function tokenFor(op) { return mintToken({ id: op.id, email: op.email, role: 'operator' }); }

const SMARTLEAD_SECRET = process.env.SMARTLEAD_WEBHOOK_SECRET || 'whsec_dGVzdC1zbWFydGxlYWQtc2VjcmV0LWZvci11YXQ=';

function smartleadSignatureHeaders(rawBody, secret) {
  const id = `uat-msg-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const timestamp = String(Math.floor(Date.now() / 1000));
  const secretBytes = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  const signedContent = `${id}.${timestamp}.${rawBody}`;
  const sig = crypto.createHmac('sha256', secretBytes).update(signedContent).digest('base64');
  return { 'webhook-id': id, 'webhook-timestamp': timestamp, 'webhook-signature': `v1,${sig}` };
}

function postSmartleadWebhook(payload) {
  const rawBody = JSON.stringify(payload);
  const headers = smartleadSignatureHeaders(rawBody, SMARTLEAD_SECRET);
  let r = request(BASE).post('/api/webhooks/smartlead').set('Content-Type', 'application/json');
  for (const [k, v] of Object.entries(headers)) r = r.set(k, v);
  return r.send(rawBody);
}

async function createWaitWorkflow(token, clientId, event, { timeout = 9999, timeoutUnit = 'days' } = {}) {
  const triggerId = crypto.randomUUID();
  const waitId = crypto.randomUUID();
  const afterId = crypto.randomUUID();
  const endId = crypto.randomUUID();
  const res = await request(BASE).post('/api/workflows').set('Authorization', `Bearer ${token}`).send({
    name: `UAT DEF-008 ${event} ${Date.now()}-${Math.random().toString(36).slice(2)}`,
    status: 'active',
    clientId,
    nodes: [
      { id: triggerId, nodeType: 'trigger', tool: 'manual_trigger', action: null, label: 'Start' },
      { id: waitId, nodeType: 'wait', tool: 'wait', configurationJson: { type: 'event', event, timeout, timeoutUnit } },
      // 'after' needs its own outgoing edge: a terminal filter/branch node
      // with no outgoing edges never gets a WorkflowRunStep recorded at all
      // (pre-existing engine behavior, unrelated to DEF-008) — the trailing
      // end_workflow node is what makes "did we reach the real handler"
      // observable here.
      { id: afterId, nodeType: 'filter', tool: 'filter', configurationJson: { matchType: 'AND', conditions: [] } },
      { id: endId, nodeType: 'action', tool: 'end_workflow', action: null, label: 'End' },
    ],
    edges: [
      { id: crypto.randomUUID(), source: triggerId, target: waitId },
      { id: crypto.randomUUID(), source: waitId, target: afterId },
      { id: crypto.randomUUID(), source: afterId, target: endId },
    ],
  });
  expect(res.status).toBe(201);
  return { ...res.body.workflow, waitNodeId: waitId, afterNodeId: afterId };
}

async function startRun(token, workflowId, triggerPayload) {
  const res = await request(BASE).post(`/api/workflows/${workflowId}/runs`).set('Authorization', `Bearer ${token}`).send({ triggerPayload });
  expect(res.status).toBe(200);
  return res.body.run.id;
}

async function waitForStep(runId, nodeId, predicate, timeoutMs, label) {
  const start = Date.now();
  let last = null;
  while (Date.now() - start < timeoutMs) {
    last = await prisma.workflowRunStep.findFirst({ where: { run_id: runId, node_id: nodeId }, orderBy: { started_at: 'desc' } });
    if (last && predicate(last)) return last;
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Timed out waiting for ${label} (run ${runId}, node ${nodeId}). Last seen: ${JSON.stringify(last)}`);
}

describe('DEF-008: wait-node resume', () => {
  let op, client, otherClient, token, senderEmail;

  beforeAll(async () => {
    const s = Date.now().toString(36);
    op = await prisma.operator.create({ data: { email: `uat-wf008-${s}@test.local`, password_hash: 'x', name: 'UAT WF008', role: 'operator', email_verified: true } });
    client = await prisma.client.create({ data: { name: `UAT WF008 Client ${s}`, created_by_operator_id: op.id } });
    otherClient = await prisma.client.create({ data: { name: `UAT WF008 Other Client ${s}`, created_by_operator_id: op.id } });
    senderEmail = `uat-wf008-sender-${s}@test.local`;
    await prisma.clientToolAccount.create({
      data: {
        client_id: client.id,
        tool_name: 'smartlead',
        account_label: 'UAT Smartlead',
        api_key_encrypted: 'x',
        created_by_operator_id: op.id,
        config_json: { senderAccountId: 'sl-acc-1', senderEmail },
      },
    });
    token = tokenFor(op);
  });

  afterAll(async () => {
    const clientIds = [client.id, otherClient.id];
    await prisma.workflowRunStep.deleteMany({ where: { run: { workflow: { client_id: { in: clientIds } } } } });
    await prisma.workflowRun.deleteMany({ where: { workflow: { client_id: { in: clientIds } } } });
    await prisma.workflowEdge.deleteMany({ where: { workflow: { client_id: { in: clientIds } } } });
    await prisma.workflowNode.deleteMany({ where: { workflow: { client_id: { in: clientIds } } } });
    await prisma.workflow.deleteMany({ where: { client_id: { in: clientIds } } });
    await prisma.lead.deleteMany({ where: { client_id: { in: clientIds } } });
    await prisma.clientToolAccount.deleteMany({ where: { client_id: client.id } });
    await prisma.client.deleteMany({ where: { id: { in: clientIds } } });
    await prisma.operator.delete({ where: { id: op.id } });
    await prisma.$disconnect();
  });

  test('a reply event resumes the correct lead\'s parked wait node, and only that node', async () => {
    const s = Date.now().toString(36);
    const leadA = await prisma.lead.create({ data: { client_id: client.id, email: `leada-${s}@test.local` } });
    const leadB = await prisma.lead.create({ data: { client_id: client.id, email: `leadb-${s}@test.local` } });

    const wf = await createWaitWorkflow(token, client.id, 'reply_received');
    const runA = await startRun(token, wf.id, { contact: { email: leadA.email } });
    const runB = await startRun(token, wf.id, { contact: { email: leadB.email } });

    await waitForStep(runA, wf.waitNodeId, (s2) => s2.status === 'waiting_event' && s2.record_id === leadA.id, 8000, 'leadA wait node parked');
    await waitForStep(runB, wf.waitNodeId, (s2) => s2.status === 'waiting_event' && s2.record_id === leadB.id, 8000, 'leadB wait node parked');

    const res = await postSmartleadWebhook({
      event_type: 'EMAIL_REPLY', from_email: senderEmail, to_email: leadA.email,
      subject: 'Re: hi', reply_body: 'sounds good', campaign_id: 999,
    });
    expect(res.status).toBe(200);

    await waitForStep(runA, wf.waitNodeId, (s2) => s2.status === 'completed', 8000, 'leadA wait node resumed');
    await waitForStep(runA, wf.afterNodeId, (s2) => s2.status === 'completed', 8000, 'leadA downstream node reached');

    // leadB's own wait node — same client, different lead — must be untouched.
    const leadBStep = await prisma.workflowRunStep.findFirst({ where: { run_id: runB, node_id: wf.waitNodeId } });
    expect(leadBStep.status).toBe('waiting_event');
  }, 40000);

  test('an open event for a lead under a different tenant with the same email does not resume', async () => {
    const s = Date.now().toString(36);
    const sharedEmail = `shared-${s}@test.local`;
    const leadMine = await prisma.lead.create({ data: { client_id: client.id, email: sharedEmail } });
    const leadOther = await prisma.lead.create({ data: { client_id: otherClient.id, email: sharedEmail } });

    const wfMine = await createWaitWorkflow(token, client.id, 'email_opened');
    const wfOther = await createWaitWorkflow(token, otherClient.id, 'email_opened');
    const runMine = await startRun(token, wfMine.id, { contact: { email: leadMine.email } });
    const runOther = await startRun(token, wfOther.id, { contact: { email: leadOther.email } });

    await waitForStep(runMine, wfMine.waitNodeId, (s2) => s2.status === 'waiting_event' && s2.record_id === leadMine.id, 8000, 'my wait node parked');
    await waitForStep(runOther, wfOther.waitNodeId, (s2) => s2.status === 'waiting_event' && s2.record_id === leadOther.id, 8000, 'other tenant wait node parked');

    const res = await postSmartleadWebhook({
      event_type: 'EMAIL_OPEN', from_email: senderEmail, to_email: sharedEmail, campaign_id: 999,
    });
    expect(res.status).toBe(200);

    await waitForStep(runMine, wfMine.waitNodeId, (s2) => s2.status === 'completed', 8000, 'my wait node resumed');

    const otherStep = await prisma.workflowRunStep.findFirst({ where: { run_id: runOther, node_id: wfOther.waitNodeId } });
    expect(otherStep.status).toBe('waiting_event');
  }, 20000);

  test('a duplicate/concurrent webhook delivery resumes the wait node exactly once', async () => {
    const s = Date.now().toString(36);
    const lead = await prisma.lead.create({ data: { client_id: client.id, email: `leaddup-${s}@test.local` } });
    const wf = await createWaitWorkflow(token, client.id, 'reply_received');
    const run = await startRun(token, wf.id, { contact: { email: lead.email } });

    await waitForStep(run, wf.waitNodeId, (s2) => s2.status === 'waiting_event' && s2.record_id === lead.id, 8000, 'wait node parked');

    const payload = { event_type: 'EMAIL_REPLY', from_email: senderEmail, to_email: lead.email, subject: 'Re: hi', reply_body: 'dup test', campaign_id: 999 };
    const [r1, r2] = await Promise.all([postSmartleadWebhook(payload), postSmartleadWebhook(payload)]);
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);

    await waitForStep(run, wf.afterNodeId, (s2) => s2.status === 'completed', 8000, 'downstream node reached exactly once');

    const afterSteps = await prisma.workflowRunStep.findMany({ where: { run_id: run, node_id: wf.afterNodeId } });
    expect(afterSteps.length).toBe(1);
    const waitStep = await prisma.workflowRunStep.findFirst({ where: { run_id: run, node_id: wf.waitNodeId } });
    expect(waitStep.status).toBe('completed');
  }, 40000);

  test('a wait node with no matching event resumes via the timeout fallback', async () => {
    const s = Date.now().toString(36);
    const lead = await prisma.lead.create({ data: { client_id: client.id, email: `leadtimeout-${s}@test.local` } });
    // Smallest configurable unit is hours; a fraction still produces a
    // near-future timeoutAt, letting this test observe a real deployed
    // 60s-interval queue tick resolve it without waiting on a full hour.
    const wf = await createWaitWorkflow(token, client.id, 'reply_received', { timeout: 0.001, timeoutUnit: 'hours' });
    const run = await startRun(token, wf.id, { contact: { email: lead.email } });

    const waitStep = await waitForStep(run, wf.waitNodeId, (s2) => s2.status === 'waiting_event' && !!s2.input_json?.timeoutAt, 8000, 'wait node parked with a timeoutAt');
    expect(new Date(waitStep.input_json.timeoutAt).getTime()).toBeLessThan(Date.now() + 60000);

    await waitForStep(run, wf.waitNodeId, (s2) => s2.status === 'completed' && s2.output_json?.resumedBy === 'timeout', 75000, 'wait node resumed by timeout');
    await waitForStep(run, wf.afterNodeId, (s2) => s2.status === 'completed', 8000, 'downstream node reached after timeout');
  }, 90000);
});
