// DEF-007 (CAMP-002): a client with only Apollo connected used to compile a
// campaign with zero send steps — looking like success (201, a real
// Campaign row) while being unable to ever actually send anything. Apollo is
// a sourcing/enrichment tool in this codebase (action-resolver.ts has no
// send action for it) — not a sending channel. Fixed by rejecting at
// POST /campaigns/plan, before the compiler even runs, with a clear error
// the frontend already surfaces via toast.error(data.error).
const request = require('supertest');
const { mintToken, BASE } = require('./helpers');
const { prisma } = require('./db');

function tokenFor(op) { return mintToken({ id: op.id, email: op.email, role: 'operator' }); }

describe('DEF-007: campaign plan rejects a client with no send-capable channel', () => {
  let op, clientApolloOnly, clientWithSmartlead;

  beforeAll(async () => {
    const s = Date.now().toString(36);
    op = await prisma.operator.create({ data: { email: `uat-def007-${s}@test.local`, password_hash: 'x', name: 'UAT DEF-007', role: 'operator', email_verified: true } });
    clientApolloOnly = await prisma.client.create({ data: { name: `UAT DEF-007 Apollo-only ${s}`, created_by_operator_id: op.id } });
    clientWithSmartlead = await prisma.client.create({ data: { name: `UAT DEF-007 Smartlead ${s}`, created_by_operator_id: op.id } });

    await prisma.clientToolAccount.create({
      data: { client_id: clientApolloOnly.id, tool_name: 'apollo', account_label: 'UAT Apollo', api_key_encrypted: 'x', created_by_operator_id: op.id },
    });
    await prisma.clientToolAccount.create({
      data: { client_id: clientWithSmartlead.id, tool_name: 'smartlead', account_label: 'UAT Smartlead', api_key_encrypted: 'x', created_by_operator_id: op.id },
    });
  });

  afterAll(async () => {
    const clientIds = [clientApolloOnly.id, clientWithSmartlead.id];
    await prisma.campaignStep.deleteMany({ where: { campaign: { client_id: { in: clientIds } } } });
    await prisma.campaign.deleteMany({ where: { client_id: { in: clientIds } } });
    await prisma.clientToolAccount.deleteMany({ where: { client_id: { in: clientIds } } });
    await prisma.client.deleteMany({ where: { id: { in: clientIds } } });
    await prisma.operator.delete({ where: { id: op.id } });
    await prisma.$disconnect();
  });

  test('Apollo-only client: /campaigns/plan rejects with a clear error, creates no campaign', async () => {
    const before = await prisma.campaign.count({ where: { client_id: clientApolloOnly.id } });

    const res = await request(BASE)
      .post('/api/campaigns/plan')
      .set('Authorization', `Bearer ${tokenFor(op)}`)
      .send({ prompt: 'Send 100 B2B leads from Apollo to a drip sequence', clientId: clientApolloOnly.id });

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(typeof res.body.error).toBe('string');
    expect(res.body.error.length).toBeGreaterThan(0);
    expect(res.body.error.toLowerCase()).toMatch(/send|channel|smartlead|brevo/);

    const after = await prisma.campaign.count({ where: { client_id: clientApolloOnly.id } });
    expect(after).toBe(before); // no doomed campaign left behind
  });

  test('positive control: a client with Smartlead connected is not blocked by this check', async () => {
    const res = await request(BASE)
      .post('/api/campaigns/plan')
      .set('Authorization', `Bearer ${tokenFor(op)}`)
      .send({ prompt: 'Send 50 B2B leads a short outreach sequence via Smartlead', clientId: clientWithSmartlead.id });

    // Whatever happens next in the (GROQ-less, rule-based-fallback) compiler
    // is out of scope here — this only proves the client wasn't rejected for
    // lacking a send-capable channel, which it has.
    if (res.body.success === false) {
      expect(res.body.error).not.toMatch(/no connected channel that can actually send/i);
    } else {
      expect(res.status).toBe(201);
    }
  });
});
