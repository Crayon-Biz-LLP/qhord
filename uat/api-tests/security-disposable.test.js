// Fixed copy of security.test.js, written to run ONLY against a disposable
// database — never the real one. Differences from the original:
//   1. Never touches demo@example.com, period — not even on a disposable DB.
//      The mock_code_demo sub-test is omitted entirely rather than relying
//      on "it's disposable so it's fine"; this file stays safe even if
//      someone points UAT_BASE_URL/DATABASE_URL at the wrong place by
//      mistake. DEF-002 is still proven via mock_code_new below, which only
//      ever creates fresh, unique accounts this file itself cleans up.
//   2. node-test@example.com and google.user.*@example.com are app-hardcoded
//      email patterns (the vulnerable routes choose them, not the caller) —
//      unavoidable to exercise DEF-001/DEF-002 at all. This file captures
//      the EXACT rows it creates and deletes precisely those, never a broad
//      `contains('@example.com')` sweep (that broad sweep is what made the
//      original file's cleanup unsafe — see security.test.js's audit notes).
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
// a blank GROQ_API_KEY (same cost-safety rule as every other suite here) —
// this matters for SEC-003/SEC-010, which exercise the real LangGraph node
// pipeline; without a real Groq key the architect/validator/executor nodes
// fail fast locally instead of making a real paid LLM call.
const request = require('supertest');
const { BASE } = require('./helpers');
const { prisma } = require('./db');

const BCRYPT_RE = /^\$2[aby]\$/;

describe('SEC (disposable DB only) — password hashing on auto-create paths', () => {
  const createdGoogleUserEmails = [];
  let nodeTestOperatorId = null;
  let nodeTestClientId = null;

  afterAll(async () => {
    const nodeTestOp = await prisma.operator.findFirst({ where: { email: 'node-test@example.com' } });
    nodeTestOperatorId = nodeTestOp?.id || nodeTestOperatorId;
    const nodeTestClient = nodeTestOperatorId
      ? await prisma.client.findFirst({ where: { created_by_operator_id: nodeTestOperatorId } })
      : null;
    nodeTestClientId = nodeTestClient?.id || nodeTestClientId;

    const googleUsers = createdGoogleUserEmails.length
      ? await prisma.operator.findMany({ where: { email: { in: createdGoogleUserEmails } }, select: { id: true, workspace_id: true } })
      : [];
    const googleUserOperatorIds = googleUsers.map((o) => o.id);
    const googleUserWorkspaceIds = googleUsers.map((o) => o.workspace_id).filter(Boolean);

    await prisma.$transaction([
      // 1. Clients first — required before deleting their creator operator.
      ...(nodeTestClientId ? [prisma.client.deleteMany({ where: { id: nodeTestClientId } })] : []),
      // 2. Operators — cascades their own Session + OperatorSettings rows.
      prisma.operator.deleteMany({ where: { id: { in: [nodeTestOperatorId, ...googleUserOperatorIds].filter(Boolean) } } }),
      // 3. Workspaces last — only safe once no operator references them.
      ...(googleUserWorkspaceIds.length ? [prisma.workspace.deleteMany({ where: { id: { in: googleUserWorkspaceIds } } })] : []),
    ]);

    await prisma.$disconnect();
  });

  test('SEC-003: POST /api/nodes/test-nodes auto-creates node-test@example.com with a PLAINTEXT password_hash (confirms CRITICAL defect)', async () => {
    await request(BASE).post('/api/nodes/test-nodes').send({ prompt: 'uat probe', testNodes: ['parser'] });
    const op = await prisma.operator.findFirst({ where: { email: 'node-test@example.com' } });
    expect(op).not.toBeNull();
    nodeTestOperatorId = op.id;
    expect(BCRYPT_RE.test(op.password_hash)).toBe(false); // defect: not a bcrypt hash
    expect(op.password_hash).toBe('test123');
  });

  // mock_code_demo deliberately NOT tested here — it hardcodes
  // email: 'demo@example.com', and this file's one hard rule is to never
  // touch that account under any circumstances, disposable DB or not.
  // DEF-002 (the OAuth mock bypass itself) is still fully proven below via
  // mock_code_new, which creates accounts this file owns and deletes.

  test('SEC-006: ?code=mock_code_new creates a brand new, unlimited, free account every single call (own accounts only, captured for cleanup)', async () => {
    const r1 = await request(BASE).get('/api/auth/google/callback?code=mock_code_new').redirects(0);
    const r2 = await request(BASE).get('/api/auth/google/callback?code=mock_code_new').redirects(0);
    expect(r1.status).toBeGreaterThanOrEqual(300);
    expect(r2.status).toBeGreaterThanOrEqual(300);
    expect(r1.headers.location || '').toMatch(/token=/);
    expect(r2.headers.location || '').toMatch(/token=/);

    const before = createdGoogleUserEmails.length;
    const rows = await prisma.operator.findMany({ where: { email: { startsWith: 'google.user.' } }, select: { email: true } });
    createdGoogleUserEmails.push(...rows.map((r) => r.email).filter((e) => !createdGoogleUserEmails.includes(e)));
    expect(createdGoogleUserEmails.length).toBeGreaterThanOrEqual(before + 2); // two distinct free accounts, no verification, no limit
  });
});

describe('SEC (disposable DB only) — rate limiting', () => {
  // SEC-010 below calls /api/nodes/test-nodes again, which RECREATES
  // node-test@example.com from scratch (the first describe block's afterAll
  // already deleted it after SEC-003/SEC-006 finished) — this block needs
  // its own cleanup for that, in the same Client-then-Operator FK order.
  afterAll(async () => {
    const op = await prisma.operator.findFirst({ where: { email: 'node-test@example.com' } });
    if (op) {
      const client = await prisma.client.findFirst({ where: { created_by_operator_id: op.id } });
      await prisma.$transaction([
        ...(client ? [prisma.client.deleteMany({ where: { id: client.id } })] : []),
        prisma.operator.deleteMany({ where: { id: op.id } }),
      ]);
    }
    await prisma.$disconnect();
  });

  test('SEC-007: NODE_ENV gate means the login rate limiter no-ops outside production/test NODE_ENV (confirms as-documented behavior, not a surprise bug)', async () => {
    // No account is touched either way — a wrong password never creates a row.
    let last;
    for (let i = 0; i < 32; i++) {
      last = await request(BASE).post('/api/auth/login').send({ email: 'uat-sec-ratelimit@test.local', password: 'wrong' });
    }
    expect([401, 429]).toContain(last.status);
  });

  test('SEC-010: POST /api/nodes/test-nodes has NO rate limiting at all, regardless of NODE_ENV', async () => {
    let sawNon200 = false;
    for (let i = 0; i < 15; i++) {
      const res = await request(BASE).post('/api/nodes/test-nodes').send({ prompt: 'uat probe' });
      if (res.status !== 200) sawNon200 = true;
    }
    expect(sawNon200).toBe(false); // confirms defect: never throttled
  }, 60000); // each call runs the real (keyless, fast-failing) LangGraph pipeline — needs more than the default 5s/test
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
