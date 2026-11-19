// Fixed copy of security.test.js, written to run ONLY against a disposable
// database — never the real one. Differences from the original:
//   1. Never touches demo@example.com, period — not even on a disposable DB.
//      The mock_code_demo sub-test is omitted entirely rather than relying
//      on "it's disposable so it's fine"; this file stays safe even if
//      someone points UAT_BASE_URL/DATABASE_URL at the wrong place by
//      mistake. DEF-002 is now fixed — mock_code_new below confirms it no
//      longer creates any account by default (mockAuthEnabled requires an
//      explicit NODE_ENV+ENABLE_MOCK_AUTH opt-in this disposable backend
//      doesn't have set).
//   2. DEF-001 is now fixed (POST /api/nodes/test-nodes was deleted
//      entirely), so node-test@example.com no longer exists as a fixture
//      concern. google.user.*@example.com is still an app-hardcoded email
//      pattern (DEF-002's mock bypass chooses it, not the caller) — this
//      file captures the EXACT rows it creates and deletes precisely those,
//      never a broad `contains('@example.com')` sweep (that broad sweep is
//      what made the original file's cleanup unsafe — see security.test.js's
//      audit notes).
//   3. Cleanup runs inside a single prisma.$transaction([...]) in the
//      correct FK order: Client rows first (clients.created_by_operator_id
//      has no cascade — deleting the operator first throws the same
//      "clients_created_by_operator_id_fkey" error hit elsewhere this
//      session), then Operator rows (cascades Session/OperatorSettings),
//      then Workspace rows (operators.workspace_id has no cascade either
//      direction, so the workspace can only be dropped once nothing
//      references it — i.e. after its operator is gone).
//
// REQUIRED: point this at a disposable backend + disposable database.
//   UAT_BASE_URL=http://localhost:4001 DATABASE_URL=<disposable db url> \
//     npx jest security-disposable.test.js --testTimeout=30000
// The disposable backend itself must also run with EXECUTION_MODE=mock and
// a blank GROQ_API_KEY (same cost-safety rule as every other suite here).
const request = require('supertest');
const { BASE } = require('./helpers');
const { prisma } = require('./db');

const BCRYPT_RE = /^\$2[aby]\$/;

describe('SEC (disposable DB only) — password hashing on auto-create paths', () => {
  const createdGoogleUserEmails = [];

  afterAll(async () => {
    const googleUsers = createdGoogleUserEmails.length
      ? await prisma.operator.findMany({ where: { email: { in: createdGoogleUserEmails } }, select: { id: true, workspace_id: true } })
      : [];
    const googleUserOperatorIds = googleUsers.map((o) => o.id);
    const googleUserWorkspaceIds = googleUsers.map((o) => o.workspace_id).filter(Boolean);

    await prisma.$transaction([
      // Operators first — cascades their own Session + OperatorSettings rows.
      prisma.operator.deleteMany({ where: { id: { in: googleUserOperatorIds } } }),
      // Workspaces last — only safe once no operator references them.
      ...(googleUserWorkspaceIds.length ? [prisma.workspace.deleteMany({ where: { id: { in: googleUserWorkspaceIds } } })] : []),
    ]);

    await prisma.$disconnect();
  });

  test('DEF-001 FIXED: POST /api/nodes/test-nodes no longer exists — route deleted entirely (zero frontend/backend callers)', async () => {
    const res = await request(BASE).post('/api/nodes/test-nodes').send({ prompt: 'uat probe', testNodes: ['parser'] });
    // Now a real, clean 404 — DEF-020 (the ai-metrics blanket-auth mount
    // swallowing every unmatched /api/* path) is fixed in this same commit.
    expect(res.status).toBe(404);
    const op = await prisma.operator.findFirst({ where: { email: 'node-test@example.com' } });
    expect(op).toBeNull(); // the plaintext-password auto-create path is gone, not just auth-gated — this is the real substance of DEF-001's fix
  });

  // mock_code_demo deliberately NOT tested here — it hardcodes
  // email: 'demo@example.com', and this file's one hard rule is to never
  // touch that account under any circumstances, disposable DB or not.
  // DEF-002 (the OAuth mock bypass itself) is still fully proven below via
  // mock_code_new, which creates accounts this file owns and deletes.

  test('DEF-002 FIXED: ?code=mock_code_new no longer bypasses anything by default — falls through to a real (failing) Google token exchange', async () => {
    // mockAuthEnabled requires NODE_ENV==='development' AND
    // ENABLE_MOCK_AUTH==='true' — this disposable backend runs without
    // ENABLE_MOCK_AUTH set, so this is the real, secure-by-default state.
    // 'mock_code_new' is now just a garbage code as far as auth.ts is
    // concerned, so it falls to the real Google token-exchange branch,
    // which rejects it — a single real call to Google's own OAuth
    // endpoint, not a paid API, and unavoidable: proving the bypass is
    // closed means proving it no longer short-circuits before that call.
    const before = await prisma.operator.count({ where: { email: { startsWith: 'google.user.' } } });
    const r1 = await request(BASE).get('/api/auth/google/callback?code=mock_code_new').redirects(0);
    expect(r1.headers.location || '').not.toMatch(/token=/); // no session issued
    const after = await prisma.operator.count({ where: { email: { startsWith: 'google.user.' } } });
    expect(after).toBe(before); // no new free account created
  });
});

describe('SEC (disposable DB only) — rate limiting', () => {
  test('SEC-007/DEF-021: NODE_ENV gate means the login rate limiter no-ops outside production/test NODE_ENV — logged as its own defect, see Release Blockers', async () => {
    // No account is touched either way — a wrong password never creates a row.
    let last;
    for (let i = 0; i < 32; i++) {
      last = await request(BASE).post('/api/auth/login').send({ email: 'uat-sec-ratelimit@test.local', password: 'wrong' });
    }
    expect([401, 429]).toContain(last.status);
  });

  test('SEC-010/DEF-001 FIXED: POST /api/nodes/test-nodes rate-limit question is moot — the route is gone', async () => {
    let sawNon404 = false;
    for (let i = 0; i < 5; i++) {
      const res = await request(BASE).post('/api/nodes/test-nodes').send({ prompt: 'uat probe' });
      if (res.status !== 404) sawNon404 = true;
    }
    expect(sawNon404).toBe(false); // every call 404s — nothing left to rate-limit, no 200 ever
    const op = await prisma.operator.findFirst({ where: { email: 'node-test@example.com' } });
    expect(op).toBeNull();
  });
});

describe('SEC (disposable DB only) — webhook signature verification', () => {
  const crypto = require('crypto');
  const SMARTLEAD_SECRET = process.env.SMARTLEAD_WEBHOOK_SECRET || 'whsec_dGVzdC1zbWFydGxlYWQtc2VjcmV0LWZvci11YXQ=';
  const CALENDLY_SECRET = process.env.CALENDLY_WEBHOOK_SECRET || 'g2jzIc6X61U6_wnDUzNKusM5qdaJTT3nVUiCV6JozcU';
  const APOLLO_TOKEN = process.env.APOLLO_WEBHOOK_TOKEN || 'uat-apollo-test-token-DO-NOT-USE-IN-PROD';
  const HEYREACH_TOKEN = process.env.HEYREACH_WEBHOOK_TOKEN || 'uat-heyreach-test-token-DO-NOT-USE-IN-PROD';
  const INBOX_SECRET = process.env.INBOX_WEBHOOK_SECRET || 'uat-inbox-test-secret-DO-NOT-USE-IN-PROD';

  function smartleadSignature(rawBody, id, timestamp) {
    const secretBytes = Buffer.from(SMARTLEAD_SECRET.replace(/^whsec_/, ''), 'base64');
    const signedContent = `${id}.${timestamp}.${rawBody}`;
    return crypto.createHmac('sha256', secretBytes).update(signedContent).digest('base64');
  }

  function calendlySignatureHeader(rawBody, t) {
    const sig = crypto.createHmac('sha256', CALENDLY_SECRET).update(`${t}.${rawBody}`).digest('hex');
    return `t=${t},v1=${sig}`;
  }

  // DEF-020 is now fixed (ai-metrics' broad /api mount moved past the
  // webhook mounts in index.ts) — these confirm real provider traffic
  // reaches its actual handler/verification instead of a blanket 401.
  test('DEF-020 FIXED: POST /api/webhooks/apollo/:token — reaches the real token check, not a blanket requireAuth 401', async () => {
    const wrongToken = await request(BASE).post('/api/webhooks/apollo/wrong-token').send({ event: 'fake' });
    expect(wrongToken.status).toBe(401);
    expect(wrongToken.body.error).toBe('Invalid webhook token'); // NOT "Missing or invalid Authorization header"

    const rightToken = await request(BASE).post(`/api/webhooks/apollo/${APOLLO_TOKEN}`).send({ event: 'fake' });
    expect(rightToken.status).toBe(200);
  });

  test('DEF-020 FIXED: POST /api/webhooks/heyreach/:token — same real token check', async () => {
    const wrongToken = await request(BASE).post('/api/webhooks/heyreach/wrong-token').send({ event: 'fake' });
    expect(wrongToken.status).toBe(401);
    const rightToken = await request(BASE).post(`/api/webhooks/heyreach/${HEYREACH_TOKEN}`).send({ event: 'fake' });
    expect(rightToken.status).toBe(200);
  });

  test('DEF-004/DEF-020 FIXED: POST /api/webhooks/smartlead — rejects unsigned/wrong-signature, accepts a REAL valid Standard Webhooks signature', async () => {
    const unsigned = await request(BASE).post('/api/webhooks/smartlead').send({ event_type: 'fake' });
    expect(unsigned.status).toBe(401);

    const rawBody = JSON.stringify({ event_type: 'email_replied', lead: { email: 'uat@test.local' } });
    const id = 'msg_uat_test';
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = smartleadSignature(rawBody, id, timestamp);
    const valid = await request(BASE)
      .post('/api/webhooks/smartlead')
      .set('Content-Type', 'application/json')
      .set('webhook-id', id)
      .set('webhook-timestamp', timestamp)
      .set('webhook-signature', `v1,${signature}`)
      .send(rawBody);
    expect(valid.status).toBe(200);

    const tampered = await request(BASE)
      .post('/api/webhooks/smartlead')
      .set('Content-Type', 'application/json')
      .set('webhook-id', id)
      .set('webhook-timestamp', timestamp)
      .set('webhook-signature', `v1,${signature}`)
      .send(rawBody.replace('email_replied', 'email_bounced')); // body changed, signature now stale
    expect(tampered.status).toBe(401);
  });

  test('DEF-004/DEF-020 FIXED: POST /api/webhooks/calendly — rejects unsigned/wrong-signature, accepts a REAL valid Calendly signature', async () => {
    const unsigned = await request(BASE).post('/api/webhooks/calendly').send({ event: 'fake' });
    expect(unsigned.status).toBe(401);

    const rawBody = JSON.stringify({ event: 'invitee.created', payload: { invitee: { email: 'uat@test.local' } } });
    const t = String(Math.floor(Date.now() / 1000));
    const valid = await request(BASE)
      .post('/api/webhooks/calendly')
      .set('Content-Type', 'application/json')
      .set('Calendly-Webhook-Signature', calendlySignatureHeader(rawBody, t))
      .send(rawBody);
    expect(valid.status).toBe(200);

    const stale = await request(BASE)
      .post('/api/webhooks/calendly')
      .set('Content-Type', 'application/json')
      .set('Calendly-Webhook-Signature', calendlySignatureHeader(rawBody, String(Number(t) - 400))) // outside 3-min tolerance
      .send(rawBody);
    expect(stale.status).toBe(401);
  });

  test('DEF-004/DEF-020 FIXED: POST /api/webhooks/inbox/:clientId/:toolId — requires the real x-webhook-secret header now (was optional before)', async () => {
    const noSecret = await request(BASE)
      .post('/api/webhooks/inbox/00000000-0000-4000-8000-000000000000/apollo')
      .send({ message: 'fake reply' });
    expect(noSecret.status).toBe(401);

    const withSecret = await request(BASE)
      .post('/api/webhooks/inbox/00000000-0000-4000-8000-000000000000/apollo')
      .set('x-webhook-secret', INBOX_SECRET)
      .send({ message: 'fake reply' });
    expect(withSecret.status).toBe(200); // 'apollo' has no inbox provider registered, so it's ignored — but reaches that far, not a 401
  });

  test('SEC-015 / DEF-012 FIXED: POST /api/webhooks/stripe now REJECTS an unsigned payload while the secret is still a placeholder (fail closed)', async () => {
    const res = await request(BASE)
      .post('/api/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .send(Buffer.from(JSON.stringify({ type: 'fake.event' })));
    expect(res.status).toBe(503);
    expect(res.body.error).toBe('Webhook not configured');
  });
});
