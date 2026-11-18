// Comprehensive authorization-coverage suite. Extends the original 3-entity
// pass to EVERY entity the app exposes: Clients, Campaigns, Workflows, Deals,
// Leads, Approvals, legacy Inbox messages, Unified Inbox (threads),
// Playbooks, Owners, Settings, Billing/Subscription, Tools/connections.
//
// For each entity we test (a) a user in another tenant (operator B, no
// relationship to operator A's data) and, where the app's model actually has
// a same-tenant/shared-workspace concept (Settings team, Approvals'
// admin-reviewer role), (b) a same-tenant user without ownership/role rights.
//
// Safety: every test that touches tools.ts's decrypt-then-call-provider path
// uses either a garbage (non-decryptable) api_key_encrypted — decrypt() throws
// synchronously, before any network call — or a validly-encrypted FAKE key
// with an unrecognized tool_name so validateToolKey() hits its local-only
// default branch. No real external/paid API is ever reached by this file.
// Same for Unified Inbox's send endpoint: the probe conversation uses a
// tool_id with no registered provider, so send fails at the "not supported"
// check, never at a real provider.sendMessage() network call.
const request = require('supertest');
const crypto = require('crypto');
const { mintToken, BASE } = require('./helpers');
const { prisma } = require('./db');
const { encrypt } = require(require('path').join(__dirname, '..', '..', 'backend', 'dist', 'config', 'encryption.js'));

function tokenFor(op, role) { return mintToken({ id: op.id, email: op.email, role: role || op.role || 'operator' }); }

let opA, opB, opAdmin, workspace;
let clientA, campaignA, workflowA, dealA, leadA, approvalA, toolAccountA_garbage, toolAccountA_corrupt, inboxMessageA, conversationA, convoMessageA, noProviderConversationA;

beforeAll(async () => {
  const s = Date.now().toString(36);

  workspace = await prisma.workspace.create({ data: { name: `UAT IDOR Workspace ${s}` } });
  opA = await prisma.operator.create({ data: { email: `uat-idor-a-${s}@test.local`, password_hash: 'x', name: 'UAT IDOR A', role: 'operator', email_verified: true, workspace_id: workspace.id } });
  opB = await prisma.operator.create({ data: { email: `uat-idor-b-${s}@test.local`, password_hash: 'x', name: 'UAT IDOR B', role: 'operator', email_verified: true } });
  // Admin in a DIFFERENT workspace from A — tests whether "admin" is scoped
  // per-workspace or is effectively a platform-wide role (it's the latter,
  // by design, per the comment in approvals.ts from a prior audit pass).
  opAdmin = await prisma.operator.create({ data: { email: `uat-idor-admin-${s}@test.local`, password_hash: 'x', name: 'UAT IDOR Admin', role: 'admin', email_verified: true } });

  clientA = await prisma.client.create({ data: { name: `UAT IDOR Client ${s}`, created_by_operator_id: opA.id } });
  campaignA = await prisma.campaign.create({ data: { client_id: clientA.id, name: 'UAT IDOR Campaign', created_by_operator_id: opA.id, status: 'draft' } });
  workflowA = await prisma.workflow.create({ data: { name: 'UAT IDOR Workflow', status: 'draft', created_by_operator_id: opA.id, client_id: clientA.id } });
  dealA = await prisma.deal.create({ data: { name: 'UAT IDOR Deal', contact: 'Contact X', amount: '$5K', health: 80, stage: 'New Lead', client_id: clientA.id } });
  leadA = await prisma.lead.create({ data: { client_id: clientA.id, campaign_id: campaignA.id, email: 'uat-idor-lead@test.local', source: 'manual', status: 'new' } });

  // Approval history row for DEF-014 (GET /approvals/history/:campaignId has no ownership check).
  await prisma.campaign.update({ where: { id: campaignA.id }, data: { status: 'pending_approval', submitted_by_operator_id: opA.id, submitted_at: new Date() } });
  approvalA = await prisma.campaignApproval.create({ data: { campaign_id: campaignA.id, requested_by_operator_id: opA.id, status: 'pending' } });

  // Legacy inbox message (DEF-015 — PUT /:id/read has no client/ownership filter).
  inboxMessageA = await prisma.inboxMessage.create({ data: { client_id: clientA.id, sender: 'prospect@uat.local', company: 'Prospect Co', campaign: 'UAT', subject: 'Re: outreach', body: 'hi', tool: 'smartlead', unread: true } });

  // Unified-inbox conversation (DEF-016 — none of these routes check clientId ownership).
  conversationA = await prisma.inboxConversation.create({
    data: { client_id: clientA.id, tool_id: 'smartlead', source_platform: 'Smartlead', external_conversation_id: `ext-${s}`, contact_email: 'prospect@uat.local', status: 'New Reply', last_message: 'hello', unread_count: 1 },
  });
  convoMessageA = await prisma.inboxConversationMessage.create({
    data: { conversation_id: conversationA.id, client_id: clientA.id, tool_id: 'smartlead', direction: 'incoming', sender: 'prospect@uat.local', body: 'Interested, tell me more', status: 'Delivered' },
  });
  // A second conversation using a tool_id with NO registered inbox provider, so the
  // /send probe below can prove the clientId bypass without ever reaching a real provider.
  noProviderConversationA = await prisma.inboxConversation.create({
    data: { client_id: clientA.id, tool_id: 'uat-no-such-provider', source_platform: 'Nonexistent', external_conversation_id: `ext-np-${s}`, contact_email: 'prospect2@uat.local', status: 'New Reply' },
  });

  // Tool account with a key that decrypt()s successfully (created with the
  // real local encrypt()) but whose tool_name is unrecognized by
  // validateToolKey(), so any route that validates/uses it stays 100% local.
  toolAccountA_garbage = await prisma.clientToolAccount.create({
    data: { client_id: clientA.id, tool_name: 'uat_fake_tool', account_label: 'UAT fake account', api_key_encrypted: encrypt('fake-key-value'), status: 'connected', created_by_operator_id: opA.id },
  });
  // Deliberately NON-decryptable ciphertext (fails the 'ivHex:encryptedHex'
  // format check in decrypt() and throws synchronously) — used only for the
  // apollo/smartlead mailbox probes below, where the route always constructs
  // a real ApolloService/SmartLeadService once decrypt() succeeds. This way
  // those probes can prove the missing ownership check without ever reaching
  // decrypt() successfully, so no real HTTP call to Apollo/Smartlead happens.
  toolAccountA_corrupt = await prisma.clientToolAccount.create({
    data: { client_id: clientA.id, tool_name: 'apollo', account_label: 'UAT corrupt-key account', api_key_encrypted: 'not-a-real-encrypted-value', status: 'connected', created_by_operator_id: opA.id },
  });
});

afterAll(async () => {
  const ids = [opA.id, opB.id, opAdmin.id];
  await prisma.inboxConversationMessage.deleteMany({ where: { client_id: clientA.id } });
  await prisma.inboxConversation.deleteMany({ where: { client_id: clientA.id } });
  await prisma.inboxMessage.deleteMany({ where: { client_id: clientA.id } });
  await prisma.clientToolAccount.deleteMany({ where: { client_id: clientA.id } });
  await prisma.campaignApproval.deleteMany({ where: { campaign_id: campaignA.id } });
  await prisma.lead.deleteMany({ where: { client_id: clientA.id } });
  await prisma.deal.deleteMany({ where: { client_id: clientA.id } });
  await prisma.workflow.deleteMany({ where: { created_by_operator_id: { in: ids } } });
  await prisma.campaign.deleteMany({ where: { created_by_operator_id: { in: ids } } });
  await prisma.client.deleteMany({ where: { created_by_operator_id: { in: ids } } });
  await prisma.operator.deleteMany({ where: { id: { in: ids } } });
  await prisma.workspace.delete({ where: { id: workspace.id } }).catch(() => {});
  await prisma.$disconnect();
});

// ── Clients (confirmed safe — ownership-checked) ────────────────────────────
describe('IDOR — Clients', () => {
  test('GET /api/clients/:id — B cannot read A\'s client', async () => {
    const res = await request(BASE).get(`/api/clients/${clientA.id}`).set('Authorization', `Bearer ${tokenFor(opB)}`);
    expect([403, 404]).toContain(res.status);
  });
  test('PUT /api/clients/:id — B cannot update A\'s client', async () => {
    const res = await request(BASE).put(`/api/clients/${clientA.id}`).set('Authorization', `Bearer ${tokenFor(opB)}`).send({ name: 'hijacked' });
    expect([403, 404]).toContain(res.status);
    const fresh = await prisma.client.findUnique({ where: { id: clientA.id } });
    expect(fresh.name).not.toBe('hijacked');
  });
  test('DELETE /api/clients/:id — B cannot delete A\'s client', async () => {
    const res = await request(BASE).delete(`/api/clients/${clientA.id}`).set('Authorization', `Bearer ${tokenFor(opB)}`);
    expect([403, 404]).toContain(res.status);
    const stillThere = await prisma.client.findUnique({ where: { id: clientA.id } });
    expect(stillThere).not.toBeNull();
  });
});

// ── Campaigns (confirmed safe — ownership-checked) ──────────────────────────
describe('IDOR — Campaigns', () => {
  test('GET /api/campaigns/:id — B cannot read A\'s campaign', async () => {
    const res = await request(BASE).get(`/api/campaigns/${campaignA.id}`).set('Authorization', `Bearer ${tokenFor(opB)}`);
    expect([403, 404]).toContain(res.status);
  });
  test('PATCH /api/campaigns/:id/draft — B cannot edit A\'s draft', async () => {
    const res = await request(BASE).patch(`/api/campaigns/${campaignA.id}/draft`).set('Authorization', `Bearer ${tokenFor(opB)}`).send({ name: 'hijacked' });
    expect([403, 404]).toContain(res.status);
  });
  test('DELETE /api/campaigns/:id — B cannot delete A\'s campaign', async () => {
    const res = await request(BASE).delete(`/api/campaigns/${campaignA.id}`).set('Authorization', `Bearer ${tokenFor(opB)}`);
    expect([403, 404]).toContain(res.status);
    const stillThere = await prisma.campaign.findUnique({ where: { id: campaignA.id } });
    expect(stillThere).not.toBeNull();
  });
  test('POST /api/campaigns/:campaignId/leads/dedup — B cannot touch A\'s campaign leads', async () => {
    const res = await request(BASE).post(`/api/campaigns/${campaignA.id}/leads/dedup`).set('Authorization', `Bearer ${tokenFor(opB)}`);
    expect([403, 404]).toContain(res.status);
  });
});

// ── Workflows (confirmed safe — ownership-checked) ──────────────────────────
describe('IDOR — Workflows', () => {
  test('GET /api/workflows/:id — B cannot read A\'s workflow', async () => {
    const res = await request(BASE).get(`/api/workflows/${workflowA.id}`).set('Authorization', `Bearer ${tokenFor(opB)}`);
    expect(res.status).toBe(404);
  });
  test('PUT /api/workflows/:id — B cannot update A\'s workflow', async () => {
    const res = await request(BASE).put(`/api/workflows/${workflowA.id}`).set('Authorization', `Bearer ${tokenFor(opB)}`).send({ name: 'hijacked' });
    expect(res.status).toBe(404);
  });
  test('DELETE /api/workflows/:id — B cannot delete A\'s workflow', async () => {
    const res = await request(BASE).delete(`/api/workflows/${workflowA.id}`).set('Authorization', `Bearer ${tokenFor(opB)}`);
    expect(res.status).toBe(404);
    const stillThere = await prisma.workflow.findUnique({ where: { id: workflowA.id } });
    expect(stillThere).not.toBeNull();
  });
});

// ── Deals: DEF-013 — PUT has NO ownership check at all. No GET/:id or
//    DELETE endpoint exists on deals.ts, so there is nothing to test there. ──
describe('IDOR — Deals', () => {
  test('DEF-013 (confirmed again): PUT /api/deals/:id — B CAN change A\'s deal', async () => {
    const res = await request(BASE).put(`/api/deals/${dealA.id}`).set('Authorization', `Bearer ${tokenFor(opB)}`).send({ stage: 'Closed' });
    expect(res.status).toBe(200); // should be 403/404 — documents the live gap
    const fresh = await prisma.deal.findUnique({ where: { id: dealA.id } });
    expect(fresh.stage).toBe('Closed'); // the write actually went through
    await prisma.deal.update({ where: { id: dealA.id }, data: { stage: 'New Lead' } }); // restore
  });
  test('No GET /api/deals/:id or DELETE /api/deals/:id route exists (N/A, not a gap to test)', () => {
    expect(true).toBe(true);
  });
});

// ── Leads: no individual GET/PUT/DELETE route exists; only the list (scoped)
//    and campaign-scoped sub-actions (ownership-checked via the campaign). ──
describe('IDOR — Leads', () => {
  test('GET /api/leads?clientId=<A\'s> — B gets an empty list, not A\'s leads', async () => {
    const res = await request(BASE).get(`/api/leads?clientId=${clientA.id}`).set('Authorization', `Bearer ${tokenFor(opB)}`);
    expect(res.status).toBe(200);
    expect(res.body.leads).toEqual([]);
  });
  test('POST /api/campaigns/:campaignId/leads/enrich — B cannot enrich A\'s campaign leads', async () => {
    const res = await request(BASE).post(`/api/campaigns/${campaignA.id}/leads/enrich`).set('Authorization', `Bearer ${tokenFor(opB)}`).send({ leadIds: [leadA.id], tool: 'uat' });
    expect([403, 404]).toContain(res.status);
  });
  test('No individual GET/PUT/DELETE /api/leads/:id route exists (N/A, not a gap to test)', () => {
    expect(true).toBe(true);
  });
});

// ── Approvals ────────────────────────────────────────────────────────────────
describe('IDOR — Approvals', () => {
  test('DEF-014 (new): GET /api/approvals/history/:campaignId — B CAN read A\'s approval history', async () => {
    const res = await request(BASE).get(`/api/approvals/history/${campaignA.id}`).set('Authorization', `Bearer ${tokenFor(opB)}`);
    expect(res.status).toBe(200); // should be 403/404 — no ownership filter on campaign_id at all
    expect(res.body.approvals.length).toBeGreaterThan(0);
    expect(res.body.approvals[0].requested_by_operator.email).toBe(opA.email); // leaks A's email
  });
  test('POST /api/approvals/review — B (unrelated operator, not admin) cannot approve A\'s campaign', async () => {
    const res = await request(BASE).post('/api/approvals/review').set('Authorization', `Bearer ${tokenFor(opB)}`).send({ campaignId: campaignA.id, action: 'approve' });
    expect(res.status).toBe(404);
    const fresh = await prisma.campaign.findUnique({ where: { id: campaignA.id } });
    expect(fresh.status).toBe('pending_approval'); // untouched
  });
  test('(by design, not a new defect) admin from an UNRELATED workspace CAN approve A\'s campaign — "admin" is a platform-wide role per a prior audit pass, confirmed here to also cross workspace boundaries', async () => {
    const res = await request(BASE).post('/api/approvals/review').set('Authorization', `Bearer ${tokenFor(opAdmin, 'admin')}`).send({ campaignId: campaignA.id, action: 'reject', comments: 'uat probe' });
    expect(res.status).toBe(200);
    const fresh = await prisma.campaign.findUnique({ where: { id: campaignA.id } });
    expect(fresh.status).toBe('rejected');
  });
});

// ── Legacy Inbox messages ────────────────────────────────────────────────────
describe('IDOR — Inbox (legacy messages)', () => {
  test('DEF-015 (new): PUT /api/inbox/:id/read — B CAN mark A\'s message read/unread', async () => {
    const res = await request(BASE).put(`/api/inbox/${inboxMessageA.id}/read`).set('Authorization', `Bearer ${tokenFor(opB)}`).send({ unread: false });
    expect(res.status).toBe(200); // should be 403/404 — zero client/ownership filter in the handler
    const fresh = await prisma.inboxMessage.findUnique({ where: { id: inboxMessageA.id } });
    expect(fresh.unread).toBe(false);
  });
});

// ── Unified Inbox (threads) — the biggest finding of this pass ─────────────
describe('IDOR — Unified Inbox (threads)', () => {
  test('DEF-016a (new, Critical): GET /api/clients/:clientId/inbox/conversations — B CAN list A\'s conversations just by putting A\'s clientId in the URL', async () => {
    const res = await request(BASE).get(`/api/clients/${clientA.id}/inbox/conversations`).set('Authorization', `Bearer ${tokenFor(opB)}`);
    expect(res.status).toBe(200); // should be 403/404 — route never checks clientId against req.user
    expect(res.body.conversations.some((c) => c.id === conversationA.id)).toBe(true);
  });

  test('DEF-016b (new, Critical): GET .../conversations/:id/messages — B CAN read A\'s prospect\'s reply content', async () => {
    const res = await request(BASE)
      .get(`/api/clients/${clientA.id}/inbox/conversations/${conversationA.id}/messages`)
      .set('Authorization', `Bearer ${tokenFor(opB)}`);
    expect(res.status).toBe(200);
    expect(res.body.messages.some((m) => m.id === convoMessageA.id && m.body.includes('Interested'))).toBe(true);
  });

  test('DEF-016c (new, Critical): PATCH .../conversations/:id/status — B CAN change A\'s conversation status (real write)', async () => {
    const res = await request(BASE)
      .patch(`/api/clients/${clientA.id}/inbox/conversations/${conversationA.id}/status`)
      .set('Authorization', `Bearer ${tokenFor(opB)}`)
      .send({ status: 'Closed' });
    expect(res.status).toBe(200);
    const fresh = await prisma.inboxConversation.findUnique({ where: { id: conversationA.id } });
    expect(fresh.status).toBe('Closed'); // B's write actually persisted
  });

  test('DEF-016d (new, Critical, probed WITHOUT a real provider call): POST .../conversations/:id/send — B\'s request reaches A\'s conversation (clientId bypass), fails only at the canSend check, not at "not found"', async () => {
    // noProviderConversationA uses tool_id 'uat-no-such-provider', which has
    // no entry in integrations/inbox/registry.ts, so getInboxProvider()
    // returns null and the route 400s at the canSend gate — this proves the
    // clientId/conversationId lookup succeeded cross-tenant (it would be a
    // 404 "Conversation not found" first if clientId were ownership-checked)
    // without ever calling a real inbox provider's sendMessage().
    const res = await request(BASE)
      .post(`/api/clients/${clientA.id}/inbox/conversations/${noProviderConversationA.id}/send`)
      .set('Authorization', `Bearer ${tokenFor(opB)}`)
      .send({ body: 'uat probe — should never be sent anywhere real' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/not supported/i); // NOT "Conversation not found" — proves the lookup succeeded
  });

  test('POST .../inbox/sync — same missing clientId check, NOT executed here (syncClientInbox\'s internals are out of scope for this pass; flagged as sharing DEF-016\'s root cause, not independently run to avoid any chance of an outbound call)', () => {
    expect(true).toBe(true);
  });
});

// ── Playbooks (shared catalog by design — flagging write access, not an IDOR) ─
describe('IDOR — Playbooks', () => {
  let createdId;
  test('DEF-018 (new, Low): POST /api/playbooks — any authenticated operator can write to the GLOBAL shared catalog (no admin/role gate)', async () => {
    const res = await request(BASE).post('/api/playbooks').set('Authorization', `Bearer ${tokenFor(opB)}`).send({ name: 'UAT probe playbook', difficulty: 'Easy', description: 'uat', category: 'UAT' });
    expect(res.status).toBe(201);
    createdId = res.body.playbook.id;
  });
  afterAll(async () => {
    if (createdId) await prisma.playbook.delete({ where: { id: createdId } }).catch(() => {});
  });
});

// ── Owners (ClientOwner) — confirmed safe, scoped to operator_id ───────────
describe('IDOR — Owners', () => {
  test('GET /api/owners — B only ever sees B\'s own owners, never A\'s', async () => {
    const res = await request(BASE).get('/api/owners').set('Authorization', `Bearer ${tokenFor(opB)}`);
    expect(res.status).toBe(200);
    expect(res.body.owners).toEqual([]);
  });
});

// ── Settings ─────────────────────────────────────────────────────────────
describe('IDOR — Settings', () => {
  test('GET /api/settings own settings/integrations fields are correctly keyed off req.user.id (no targetable id param exists on this route)', async () => {
    const res = await request(BASE).get('/api/settings').set('Authorization', `Bearer ${tokenFor(opB)}`);
    expect(res.status).toBe(200);
    expect(res.body.integrations).toEqual([]); // B has no tool accounts — this part is correctly scoped
  });

  test('DEF-019 (new, High — NOT an IDOR in the route itself, a bootstrap bug): first GET /api/settings for a brand-new operator silently merges them into an ARBITRARY pre-existing workspace and leaks its real team roster', async () => {
    // lib/operator-bootstrap.ts's ensureOperatorBootstrap(), called by this
    // route, does `prisma.workspace.findFirst()` with ZERO scoping when the
    // calling operator has no workspace yet, and permanently attaches them
    // to whatever workspace that returns. In this environment that is a
    // real, pre-existing workspace with a real operator in it — so B (who
    // has no relationship to that workspace at all) ends up seeing that
    // operator's name/email/role/created_at in `team`, and is now actually
    // linked to their workspace_id in the DB, not just misreported.
    const res = await request(BASE).get('/api/settings').set('Authorization', `Bearer ${tokenFor(opB)}`);
    expect(res.status).toBe(200);
    expect(res.body.team.length).toBeGreaterThan(0); // documents the actual (buggy) behavior
    const fresh = await prisma.operator.findUnique({ where: { id: opB.id } });
    expect(fresh.workspace_id).not.toBeNull(); // B was really merged into someone else's workspace
    expect(fresh.workspace_id).not.toBe(workspace.id); // not even OUR fixture workspace — a pre-existing, unrelated one
  });
});

// ── Billing/Subscription — confirmed safe, every route is keyed off
//    req.user.id with no clientId/operatorId parameter to redirect at A. ──
describe('IDOR — Billing/Subscription', () => {
  test('GET /api/subscription/credits — B cannot reach A\'s client credit balance (no client-targeting param exists)', async () => {
    const res = await request(BASE).get('/api/subscription/credits').set('Authorization', `Bearer ${tokenFor(opB)}`);
    expect(res.status).toBe(200);
    expect(res.body.credits).toBeNull(); // B has no client at all yet
  });
});

// ── Tools/connections — DEF-017: multiple unscoped :id / :clientId routes ──
describe('IDOR — Tools/connections', () => {
  test('DEF-017a (new, Medium): GET /api/tools/accounts/:clientId — B CAN list A\'s connected tool accounts (metadata) just by URL param', async () => {
    const res = await request(BASE).get(`/api/tools/accounts/${clientA.id}`).set('Authorization', `Bearer ${tokenFor(opB)}`);
    expect(res.status).toBe(200);
    expect(res.body.accounts.some((a) => a.id === toolAccountA_garbage.id)).toBe(true);
  });

  test('DEF-017b (new, Critical, probed WITHOUT a network call): GET /api/tools/apollo/mailboxes?accountId=<A\'s> — B\'s request reaches A\'s account and attempts decrypt() (ownership would 404 first)', async () => {
    const res = await request(BASE).get(`/api/tools/apollo/mailboxes?accountId=${toolAccountA_corrupt.id}`).set('Authorization', `Bearer ${tokenFor(opB)}`);
    // toolAccountA_corrupt's key is deliberately non-decryptable, so decrypt()
    // throws BEFORE ApolloService is ever constructed — zero network calls.
    // An ownership-scoped route would 404 ("account not found for this
    // operator") before even reaching decrypt(); this one 500s instead,
    // proving it found and tried to use A's account.
    expect(res.status).not.toBe(404);
    expect(res.status).toBe(500);
  });

  test('DEF-017b2 (new, Critical, same probe, same account reused — tool_name is irrelevant to which route you hit): GET /api/tools/smartlead/mailboxes?accountId=<A\'s> — same bypass, same zero-network-call proof', async () => {
    const res = await request(BASE).get(`/api/tools/smartlead/mailboxes?accountId=${toolAccountA_corrupt.id}`).set('Authorization', `Bearer ${tokenFor(opB)}`);
    expect(res.status).not.toBe(404);
    expect(res.status).toBe(500);
  });

  test('DEF-017c (new, High, probed WITHOUT a network call): POST /api/tools/accounts/:id/test — B CAN trigger a connection test against A\'s tool account', async () => {
    const res = await request(BASE).post(`/api/tools/accounts/${toolAccountA_garbage.id}/test`).set('Authorization', `Bearer ${tokenFor(opB)}`);
    // tool_name 'uat_fake_tool' is unrecognized by validateToolKey() -> local-only
    // default branch (checks the key string is non-empty) -> always "success", no network.
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
  });

  test('DEF-017d (new, High): PATCH /api/tools/accounts/:id/config — B CAN overwrite A\'s tool account config (real write)', async () => {
    const res = await request(BASE).patch(`/api/tools/accounts/${toolAccountA_garbage.id}/config`).set('Authorization', `Bearer ${tokenFor(opB)}`).send({ config: { hijacked: true } });
    expect(res.status).toBe(200);
    const fresh = await prisma.clientToolAccount.findUnique({ where: { id: toolAccountA_garbage.id } });
    expect(fresh.config_json).toEqual({ hijacked: true });
  });

  test('DEF-017e (new, High): POST /api/tools/accounts — B CAN attach a brand-new tool account to A\'s client (clientId never checked against caller)', async () => {
    const res = await request(BASE).post('/api/tools/accounts').set('Authorization', `Bearer ${tokenFor(opB)}`).send({ clientId: clientA.id, toolName: 'uat_fake_tool_2', accountLabel: 'B-planted account', apiKey: 'fake-nonempty-key' });
    expect(res.status).toBe(201);
    expect(res.body.account.client_id).toBe(clientA.id);
    await prisma.clientToolAccount.delete({ where: { id: res.body.account.id } }); // our own planted row, clean up immediately
  });

  test('DEF-017f (new, High): DELETE /api/tools/accounts/:id — B CAN delete A\'s tool account', async () => {
    // Use a disposable duplicate so earlier tests in this block that still
    // reference toolAccountA_garbage.id aren't affected by delete ordering.
    const disposable = await prisma.clientToolAccount.create({
      data: { client_id: clientA.id, tool_name: 'uat_fake_tool', account_label: 'disposable for delete probe', api_key_encrypted: encrypt('fake-key-value'), status: 'connected', created_by_operator_id: opA.id },
    });
    const res = await request(BASE).delete(`/api/tools/accounts/${disposable.id}`).set('Authorization', `Bearer ${tokenFor(opB)}`);
    expect(res.status).toBe(204);
    const stillThere = await prisma.clientToolAccount.findUnique({ where: { id: disposable.id } });
    expect(stillThere).toBeNull(); // really deleted
  });
});

// ── Positive controls — operator A can still do all of the above on their own data ──
describe('(positive control) operator A retains full access to their own resources', () => {
  test('A can read/update their own campaign, workflow, client', async () => {
    const t = tokenFor(opA);
    const c = await request(BASE).get(`/api/campaigns/${campaignA.id}`).set('Authorization', `Bearer ${t}`);
    const w = await request(BASE).get(`/api/workflows/${workflowA.id}`).set('Authorization', `Bearer ${t}`);
    const cl = await request(BASE).get(`/api/clients/${clientA.id}`).set('Authorization', `Bearer ${t}`);
    expect(c.status).toBe(200);
    expect(w.status).toBe(200);
    expect(cl.status).toBe(200);
  });
});
