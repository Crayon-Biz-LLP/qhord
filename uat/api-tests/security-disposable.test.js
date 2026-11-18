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
    // TEMPORARY: this is 401, not a clean 404, purely because of DEF-020
    // (not yet fixed as of this commit) — any unmatched /api/* path gets
    // intercepted by ai-metrics.ts's blanket requireAuth before Express
    // ever gets to return a real 404. Tighten this to expect(404) in the
    // same commit that lands the DEF-004+DEF-020 fix.
    expect(res.status).toBe(401);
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
    // Same TEMPORARY 401-not-404 caveat as the DEF-001 test above (DEF-020
    // interaction) — tighten to 404 alongside that one.
    let sawUnexpected = false;
    for (let i = 0; i < 5; i++) {
      const res = await request(BASE).post('/api/nodes/test-nodes').send({ prompt: 'uat probe' });
      if (res.status !== 401) sawUnexpected = true;
    }
    expect(sawUnexpected).toBe(false); // every call rejected the same way — nothing left to rate-limit, no 200 ever
    const op = await prisma.operator.findFirst({ where: { email: 'node-test@example.com' } });
    expect(op).toBeNull();
  });
});

describe('SEC (disposable DB only) — webhook signature verification', () => {
  // DEF-020 (new, found during this pass): index.ts mounts aiMetricsRoutes
  // broadly at app.use('/api', aiMetricsRoutes) (line 90) with an
  // unconditional router.use(requireAuth) inside it. Express routes that to
  // EVERY /api/* request that reaches it, not just ai-metrics' own paths —
  // so any route registered AFTER line 90 that was never meant to need auth
  // (webhooks.ts, inbox-webhooks.ts) now gets intercepted and 401'd before
  // it's ever reached, UNLESS it was registered earlier with its own exact
  // prefix (stripe-webhook.ts at line 63, and auth.ts/node-status.ts before
  // line 90, are unaffected). Confirmed live on both the real backend
  // (port 4000) and this disposable one (port 4001) — same code, so this
  // isn't disposable-DB-specific. Real Apollo/Smartlead/HeyReach/Calendly
  // never send a platform Bearer JWT, so right now NONE of their webhooks
  // can ever reach their handlers in the deployed app — this is the same
  // root cause as DEF-005's dashboard/metrics shadowing, but far more
  // severe: it's not dead code, it's silently broken inbound delivery.
  // It also means DEF-004's original "accepts unsigned payloads" framing is
  // currently masked for these four providers specifically (they can't be
  // reached AT ALL without a JWT) — Stripe (mounted earlier, its own path)
  // is NOT affected and remains independently exploitable (DEF-012).
  test('DEF-020: POST /api/webhooks/apollo — real provider traffic 401s before ever reaching the handler (no JWT = never processed)', async () => {
    const res = await request(BASE).post('/api/webhooks/apollo').send({ event: 'fake', data: {} });
    expect(res.status).toBe(401);
    expect(res.body.message).toMatch(/Authorization header/i);
  });

  test('DEF-020: POST /api/webhooks/smartlead — same mount-order bug, same result', async () => {
    const res = await request(BASE).post('/api/webhooks/smartlead').send({ event: 'fake' });
    expect(res.status).toBe(401);
  });

  test('DEF-020: POST /api/webhooks/heyreach — same mount-order bug, same result', async () => {
    const res = await request(BASE).post('/api/webhooks/heyreach').send({ event: 'fake' });
    expect(res.status).toBe(401);
  });

  test('DEF-020: POST /api/webhooks/calendly — same mount-order bug, same result', async () => {
    const res = await request(BASE).post('/api/webhooks/calendly').send({ event: 'fake' });
    expect(res.status).toBe(401);
  });

  test('DEF-020: POST /api/webhooks/inbox/:clientId/:toolId — same mount-order bug, same result (even for an arbitrary/nonexistent clientId)', async () => {
    const res = await request(BASE)
      .post('/api/webhooks/inbox/00000000-0000-4000-8000-000000000000/apollo')
      .send({ message: 'fake reply' });
    expect(res.status).toBe(401);
  });

  test('SEC-015 / DEF-012 (confirmed again): POST /api/webhooks/stripe accepts an unsigned payload — mounted BEFORE the DEF-020 mount-order bug, so this one really is reachable, and really is unprotected', async () => {
    const res = await request(BASE)
      .post('/api/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .send(Buffer.from(JSON.stringify({ type: 'fake.event' })));
    expect(res.status).toBe(200); // documents the actual (risky) behavior — whsec_REPLACE placeholder fallback
    expect(res.body.warning).toBe('webhook_secret_not_configured');
  });
});
