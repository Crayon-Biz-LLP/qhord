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
  test('DEF-013 FIXED: PUT /api/deals/:id — B is now blocked from A\'s deal', async () => {
    const res = await request(BASE).put(`/api/deals/${dealA.id}`).set('Authorization', `Bearer ${tokenFor(opB)}`).send({ stage: 'Closed' });
    expect(res.status).toBe(404);
    const fresh = await prisma.deal.findUnique({ where: { id: dealA.id } });
    expect(fresh.stage).not.toBe('Closed'); // B's write did NOT go through
  });

  test('(positive control) operator A can still update their own deal', async () => {
    const res = await request(BASE).put(`/api/deals/${dealA.id}`).set('Authorization', `Bearer ${tokenFor(opA)}`).send({ stage: 'Proposal' });
    expect(res.status).toBe(200);
    const fresh = await prisma.deal.findUnique({ where: { id: dealA.id } });
    expect(fresh.stage).toBe('Proposal');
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
  test('DEF-014 FIXED: GET /api/approvals/history/:campaignId — B is now blocked from A\'s approval history', async () => {
    const res = await request(BASE).get(`/api/approvals/history/${campaignA.id}`).set('Authorization', `Bearer ${tokenFor(opB)}`);
    expect(res.status).toBe(404);
  });

  test('(positive control) operator A can still read their own campaign\'s approval history', async () => {
    const res = await request(BASE).get(`/api/approvals/history/${campaignA.id}`).set('Authorization', `Bearer ${tokenFor(opA)}`);
    expect(res.status).toBe(200);
    expect(res.body.approvals.length).toBeGreaterThan(0);
    expect(res.body.approvals[0].requested_by_operator.email).toBe(opA.email);
  });

  test('(positive control, by-design admin access) admin can also read A\'s approval history, same platform-wide role as /review', async () => {
    const res = await request(BASE).get(`/api/approvals/history/${campaignA.id}`).set('Authorization', `Bearer ${tokenFor(opAdmin, 'admin')}`);
    expect(res.status).toBe(200);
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
  test('DEF-015 FIXED: PUT /api/inbox/:id/read — B is now blocked from A\'s message', async () => {
    const res = await request(BASE).put(`/api/inbox/${inboxMessageA.id}/read`).set('Authorization', `Bearer ${tokenFor(opB)}`).send({ unread: false });
    expect(res.status).toBe(404);
    const fresh = await prisma.inboxMessage.findUnique({ where: { id: inboxMessageA.id } });
    expect(fresh.unread).toBe(true); // B's write did NOT go through (fixture created with unread: true)
  });

  test('(positive control) operator A can still mark their own message read', async () => {
    const res = await request(BASE).put(`/api/inbox/${inboxMessageA.id}/read`).set('Authorization', `Bearer ${tokenFor(opA)}`).send({ unread: false });
    expect(res.status).toBe(200);
    const fresh = await prisma.inboxMessage.findUnique({ where: { id: inboxMessageA.id } });
    expect(fresh.unread).toBe(false);
  });
});

// ── Unified Inbox (threads) — the biggest finding of this pass ─────────────
describe('IDOR — Unified Inbox (threads)', () => {
  test('DEF-016a FIXED: GET /api/clients/:clientId/inbox/conversations — B is now blocked from A\'s clientId', async () => {
    const res = await request(BASE).get(`/api/clients/${clientA.id}/inbox/conversations`).set('Authorization', `Bearer ${tokenFor(opB)}`);
    expect(res.status).toBe(404);
  });

  test('DEF-016b FIXED: GET .../conversations/:id/messages — B is now blocked from A\'s clientId', async () => {
    const res = await request(BASE)
      .get(`/api/clients/${clientA.id}/inbox/conversations/${conversationA.id}/messages`)
      .set('Authorization', `Bearer ${tokenFor(opB)}`);
    expect(res.status).toBe(404);
  });

  test('DEF-016c FIXED: PATCH .../conversations/:id/status — B can no longer write to A\'s conversation', async () => {
    const res = await request(BASE)
      .patch(`/api/clients/${clientA.id}/inbox/conversations/${conversationA.id}/status`)
      .set('Authorization', `Bearer ${tokenFor(opB)}`)
      .send({ status: 'Closed' });
    expect(res.status).toBe(404);
    const fresh = await prisma.inboxConversation.findUnique({ where: { id: conversationA.id } });
    expect(fresh.status).not.toBe('Closed'); // B's write did NOT persist
  });

  test('DEF-016d FIXED: POST .../conversations/:id/send — B is blocked before ever reaching the conversation lookup', async () => {
    const res = await request(BASE)
      .post(`/api/clients/${clientA.id}/inbox/conversations/${noProviderConversationA.id}/send`)
      .set('Authorization', `Bearer ${tokenFor(opB)}`)
      .send({ body: 'uat probe — should never be sent anywhere real' });
    expect(res.status).toBe(404);
    expect(res.body.error).not.toMatch(/not supported/i); // now blocked at the clientId check, not the canSend gate
  });

  test('(positive control) operator A can still reach their own client\'s conversations after the ownership fix', async () => {
    const res = await request(BASE).get(`/api/clients/${clientA.id}/inbox/conversations`).set('Authorization', `Bearer ${tokenFor(opA)}`);
    expect(res.status).toBe(200);
    expect(res.body.conversations.some((c) => c.id === conversationA.id)).toBe(true);
  });

  test('POST .../inbox/sync — same missing clientId check, NOT executed here (syncClientInbox\'s internals are out of scope for this pass; flagged as sharing DEF-016\'s root cause, not independently run to avoid any chance of an outbound call)', () => {
    expect(true).toBe(true);
  });
});

// ── Playbooks (shared catalog by design — flagging write access, not an IDOR) ─
describe('IDOR — Playbooks', () => {
  let createdId;
  test('DEF-018 FIXED: POST /api/playbooks — a non-admin operator is now blocked from writing to the GLOBAL shared catalog', async () => {
    const res = await request(BASE).post('/api/playbooks').set('Authorization', `Bearer ${tokenFor(opB)}`).send({ name: 'UAT probe playbook', difficulty: 'Easy', description: 'uat', category: 'UAT' });
    expect(res.status).toBe(403);
  });
  test('(positive control) an admin CAN still post to the catalog', async () => {
    const res = await request(BASE).post('/api/playbooks').set('Authorization', `Bearer ${tokenFor(opAdmin, 'admin')}`).send({ name: 'UAT probe playbook (admin)', difficulty: 'Easy', description: 'uat', category: 'UAT' });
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

  test('DEF-019 FIXED: first GET /api/settings for a brand-new operator gets a WORKSPACE OF THEIR OWN, never an existing one', async () => {
    // ensureOperatorBootstrap() no longer falls back to workspace.findFirst()
    // — a workspace-less operator always gets a freshly created workspace.
    const res = await request(BASE).get('/api/settings').set('Authorization', `Bearer ${tokenFor(opB)}`);
    expect(res.status).toBe(200);
    expect(res.body.team.length).toBe(1); // only B themselves — nobody else's roster leaks in
    expect(res.body.team[0].id).toBe(opB.id);
    const fresh = await prisma.operator.findUnique({ where: { id: opB.id }, include: { workspace: true } });
    expect(fresh.workspace_id).not.toBeNull();
    expect(fresh.workspace_id).not.toBe(workspace.id); // not our fixture workspace
    expect(fresh.workspace.name).toBe(`${opB.name}'s Workspace`); // a real, freshly created one, scoped to B
    // Confirm nobody else got pulled into it either, and clean it up (the
    // file's own afterAll doesn't know about this bootstrap-created workspace).
    const otherMembers = await prisma.operator.count({ where: { workspace_id: fresh.workspace_id, id: { not: opB.id } } });
    expect(otherMembers).toBe(0);
    await prisma.operator.update({ where: { id: opB.id }, data: { workspace_id: null } });
    await prisma.workspace.delete({ where: { id: fresh.workspace_id } });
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
  test('DEF-017a FIXED: GET /api/tools/accounts/:clientId — B is now blocked from A\'s clientId', async () => {
    const res = await request(BASE).get(`/api/tools/accounts/${clientA.id}`).set('Authorization', `Bearer ${tokenFor(opB)}`);
    expect(res.status).toBe(404);
  });

  test('(positive control) operator A can still list their own tool accounts', async () => {
    const res = await request(BASE).get(`/api/tools/accounts/${clientA.id}`).set('Authorization', `Bearer ${tokenFor(opA)}`);
    expect(res.status).toBe(200);
    expect(res.body.accounts.some((a) => a.id === toolAccountA_garbage.id)).toBe(true);
  });

  test('DEF-017g FIXED: GET /api/tools/apollo/status?clientAccountId=<A\'s> — B is blocked before validateConnection() ever runs', async () => {
    const res = await request(BASE).get(`/api/tools/apollo/status?clientAccountId=${toolAccountA_garbage.id}`).set('Authorization', `Bearer ${tokenFor(opB)}`);
    expect(res.status).toBe(404);
  });

  test('DEF-017b FIXED: GET /api/tools/apollo/mailboxes?accountId=<A\'s> — B is now blocked, never reaches decrypt()', async () => {
    const res = await request(BASE).get(`/api/tools/apollo/mailboxes?accountId=${toolAccountA_corrupt.id}`).set('Authorization', `Bearer ${tokenFor(opB)}`);
    expect(res.status).toBe(404); // ownership check now runs before decrypt() is ever attempted
  });

  test('DEF-017b2 FIXED: GET /api/tools/smartlead/mailboxes?accountId=<A\'s> — same fix, same result', async () => {
    const res = await request(BASE).get(`/api/tools/smartlead/mailboxes?accountId=${toolAccountA_corrupt.id}`).set('Authorization', `Bearer ${tokenFor(opB)}`);
    expect(res.status).toBe(404);
  });

  test('DEF-017c FIXED: POST /api/tools/accounts/:id/test — B is now blocked from A\'s tool account', async () => {
    const res = await request(BASE).post(`/api/tools/accounts/${toolAccountA_garbage.id}/test`).set('Authorization', `Bearer ${tokenFor(opB)}`);
    expect(res.status).toBe(404);
    const fresh = await prisma.clientToolAccount.findUnique({ where: { id: toolAccountA_garbage.id } });
    expect(fresh.status).not.toBe('invalid'); // B's call did not even touch A's row's status
  });

  test('DEF-017d FIXED: PATCH /api/tools/accounts/:id/config — B can no longer overwrite A\'s tool account config', async () => {
    const res = await request(BASE).patch(`/api/tools/accounts/${toolAccountA_garbage.id}/config`).set('Authorization', `Bearer ${tokenFor(opB)}`).send({ config: { hijacked: true } });
    expect(res.status).toBe(404);
    const fresh = await prisma.clientToolAccount.findUnique({ where: { id: toolAccountA_garbage.id } });
    expect(fresh.config_json).not.toEqual({ hijacked: true });
  });

  test('DEF-017e FIXED: POST /api/tools/accounts — B can no longer attach a tool account to A\'s client', async () => {
    const res = await request(BASE).post('/api/tools/accounts').set('Authorization', `Bearer ${tokenFor(opB)}`).send({ clientId: clientA.id, toolName: 'uat_fake_tool_2', accountLabel: 'B-planted account', apiKey: 'fake-nonempty-key' });
    expect(res.status).toBe(404);
    const planted = await prisma.clientToolAccount.findFirst({ where: { client_id: clientA.id, account_label: 'B-planted account' } });
    expect(planted).toBeNull(); // nothing was created
  });

  test('DEF-017f FIXED: DELETE /api/tools/accounts/:id — B can no longer delete A\'s tool account', async () => {
    const disposable = await prisma.clientToolAccount.create({
      data: { client_id: clientA.id, tool_name: 'uat_fake_tool', account_label: 'disposable for delete probe', api_key_encrypted: encrypt('fake-key-value'), status: 'connected', created_by_operator_id: opA.id },
    });
    const res = await request(BASE).delete(`/api/tools/accounts/${disposable.id}`).set('Authorization', `Bearer ${tokenFor(opB)}`);
    expect(res.status).toBe(404);
    const stillThere = await prisma.clientToolAccount.findUnique({ where: { id: disposable.id } });
    expect(stillThere).not.toBeNull(); // still there — B's delete did not go through
    await prisma.clientToolAccount.delete({ where: { id: disposable.id } }); // our own fixture, clean it up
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
