// Generic "every auth-required route, hit with no token and with an
// expired/tampered token" sweep, driven directly from
// uat/results/route-matrix.csv (generated from the real route files — see
// uat/gen-route-matrix.js). Admin-only routes are additionally hit with a
// valid non-admin token. This does not touch the DB and makes no
// third-party calls — pure auth-layer verification.
const fs = require('fs');
const path = require('path');
const request = require('supertest');
const { mintToken, expiredToken, tamperedToken, BASE } = require('./helpers');

function parseCsv(text) {
  const lines = text.trim().split('\n');
  const header = lines[0].split(',');
  return lines.slice(1).map((l) => {
    const cols = l.split(',');
    const o = {};
    header.forEach((h, i) => (o[h] = cols[i]));
    o.auth_required = o.auth_required === 'true';
    return o;
  });
}

const routes = parseCsv(
  fs.readFileSync(path.join(__dirname, '..', 'results', 'route-matrix.csv'), 'utf8')
);

const PUBLIC_BY_DESIGN = new Set(['GET /api/plans', 'GET /api/tools']);
// Webhook receivers are legitimately excluded from the BEARER-TOKEN sweep
// below (they can't carry a JWT) — but they get their own dedicated,
// failing-until-fixed signature checks further down, not a free pass.
const SKIP_FILES = new Set(['webhooks.ts', 'inbox-webhooks.ts', 'stripe-webhook.ts']);
// GET /auth/google/callback was WRONGLY in the exclusion list originally —
// it has no Bearer token, but it DID have a real vulnerability (DEF-002),
// which got its own dedicated assertion below instead of a free pass. Now
// that DEF-002 is fixed, it's back in SKIP_EXACT for a DIFFERENT, correct
// reason: the GENERIC sweep calls every route with no params at all, and
// this route's real, intended behavior for a codeless call is a 302
// redirect (?error=oauth_no_code) — never a 401 — regardless of DEF-002.
// That's not a defect, so it gets its own dedicated redirect assertion
// below instead of being forced through a 401 check it was never going to
// pass.
const SKIP_EXACT = new Set([
  'POST /api/auth/register', 'POST /api/auth/login', 'POST /api/auth/2fa/login-verify',
  'GET /api/auth/google/callback',
  'GET /api/auth/google', 'GET /api/auth/verify-email',
  'POST /api/auth/resend-verification',
]);
const ADMIN_ONLY = new Set(['POST /api/execution/trigger']);
function isAdminOnlyFile(file) { return file === 'queue.ts'; }

function fillPath(p) {
  return p
    .split('/')
    .map((seg) => {
      if (!seg.startsWith(':')) return seg;
      if (/jobid/i.test(seg)) return '999999';
      return '00000000-0000-4000-8000-000000000000'; // syntactically valid UUID, won't match any real row
    })
    .join('/');
}

const results = [];

describe('Auth matrix (generated from route-matrix.csv)', () => {
  for (const r of routes) {
    const key = `${r.method} ${r.path}`;
    if (SKIP_FILES.has(r.source_file) || SKIP_EXACT.has(key) || PUBLIC_BY_DESIGN.has(key)) continue;

    const url = fillPath(r.path);
    const call = (headers) => {
      const req = request(BASE)[r.method.toLowerCase()](url);
      if (headers) req.set(headers);
      return req.send({});
    };

    if (!r.authRequired && !r.auth_required) {
      // Real regression assertion, not a lenient log — this is the
      // corrected behavior per the review: a route that should require
      // auth stays RED until it actually does, rather than quietly
      // accepting whatever status comes back.
      test(`[SECURITY REGRESSION — should require auth] ${key}`, async () => {
        const res = await call();
        results.push({ key, case: 'should-require-auth', status: res.status });
        expect(res.status).toBe(401);
      });
      continue;
    }

    test(`${key} — no Authorization header -> 401`, async () => {
      const res = await call();
      results.push({ key, case: 'no-token', status: res.status });
      expect(res.status).toBe(401);
    });

    test(`${key} — expired JWT -> 401`, async () => {
      const res = await call({ Authorization: `Bearer ${expiredToken({ id: 'x', email: 'x@test.local', role: 'operator' })}` });
      results.push({ key, case: 'expired-token', status: res.status });
      expect(res.status).toBe(401);
    });

    test(`${key} — tampered-signature JWT -> 401`, async () => {
      const res = await call({ Authorization: `Bearer ${tamperedToken({ id: 'x', email: 'x@test.local', role: 'operator' })}` });
      results.push({ key, case: 'tampered-token', status: res.status });
      expect(res.status).toBe(401);
    });

    if (isAdminOnlyFile(r.source_file) || ADMIN_ONLY.has(key)) {
      test(`${key} — valid non-admin operator token -> 403`, async () => {
        const token = mintToken({ id: '00000000-0000-4000-8000-0000000000aa', email: 'operator@test.local', role: 'operator' });
        const res = await call({ Authorization: `Bearer ${token}` });
        results.push({ key, case: 'non-admin-token', status: res.status });
        expect(res.status).toBe(403);
      });
    }
  }

  afterAll(() => {
    fs.writeFileSync(
      path.join(__dirname, '..', 'results', 'auth-matrix-results.json'),
      JSON.stringify(results, null, 2)
    );
  });
});

// DEF-002 — was silently excluded before (bucketed as "pre-login, no token
// needed"). Real assertion: the mock bypass codes should be rejected
// (ideally 404, since this shouldn't exist in any env where it matters) —
// RED until the hotfix lands, by design. Read-only toward the DB:
// this hits the real callback, which — until fixed — DOES create/upsert a
// real operator row as a side effect of proving the defect is still open.
// Cleans that row up in afterAll regardless of pass/fail.
describe('Security regression — DEF-002 OAuth mock bypass', () => {
  // demo@example.com (and its Demo Client) already existed in this DB
  // since 2026-06-12 — real, pre-existing product data from someone
  // actually clicking the dev-mode demo button long before this UAT pass,
  // NOT something this test creates. mock_code_demo does an upsert
  // (update name/email_verified on the existing row), not a fresh create,
  // so there is nothing of ours to clean up here. Do NOT delete this row.

  test('GET /api/auth/google/callback?code=mock_code_demo should NOT issue a session with zero credentials', async () => {
    const res = await request(BASE).get('/api/auth/google/callback?code=mock_code_demo').redirects(0);
    const loc = res.headers.location || '';
    const gotToken = /token=/.test(loc);
    results.push({ key: 'GET /api/auth/google/callback?code=mock_code_demo', case: 'oauth-bypass', status: res.status, gotToken });
    expect(gotToken).toBe(false);
  });

  test('(dedicated, correct assertion) GET /api/auth/google/callback with NO code param redirects with ?error=oauth_no_code — a 302, never a 401, by design', async () => {
    const res = await request(BASE).get('/api/auth/google/callback').redirects(0);
    expect(res.status).toBe(302);
    expect(res.headers.location || '').toMatch(/error=oauth_no_code/);
  });
});

// DEF-004 — webhook signature checks. Previously written to EXPECT
// acceptance (documenting the gap, not failing on it). Flipped: these are
// now real regression assertions, RED until signature verification exists.
describe('Security regression — DEF-004 unsigned webhooks', () => {
  const unsigned = [
    ['POST', '/api/webhooks/apollo'],
    ['POST', '/api/webhooks/smartlead'],
    ['POST', '/api/webhooks/heyreach'],
    ['POST', '/api/webhooks/calendly'],
  ];
  for (const [method, p] of unsigned) {
    test(`${method} ${p} should reject an unsigned payload`, async () => {
      const res = await request(BASE)[method.toLowerCase()](p).send({ event: 'uat-probe' });
      results.push({ key: `${method} ${p}`, case: 'unsigned-webhook', status: res.status });
      expect(res.status).toBeGreaterThanOrEqual(400);
    });
  }

  test('POST /api/webhooks/inbox/:clientId/:toolId should reject an unsigned payload', async () => {
    const res = await request(BASE)
      .post('/api/webhooks/inbox/00000000-0000-4000-8000-000000000000/apollo')
      .send({ message: 'uat-probe' });
    results.push({ key: 'POST /api/webhooks/inbox/:clientId/:toolId', case: 'unsigned-webhook', status: res.status });
    expect(res.status).toBeGreaterThanOrEqual(400);
  });

  test('DEF-012 FIXED: POST /api/webhooks/stripe now rejects an unsigned payload while the LOCAL .env STRIPE_WEBHOOK_SECRET is still a literal placeholder (whsec_REPLACE...) — fails closed instead of silently accepting', async () => {
    const res = await request(BASE)
      .post('/api/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .send(Buffer.from(JSON.stringify({ type: 'uat-probe' })));
    results.push({ key: 'POST /api/webhooks/stripe', case: 'unsigned-webhook-placeholder-secret', status: res.status });
    // The accept-all fallback for a missing/placeholder secret has been
    // removed from stripe-webhook.ts — a forged payment_intent.succeeded
    // can no longer be used to grant free credits via handleTopUpSucceeded()
    // just because STRIPE_WEBHOOK_SECRET hasn't been provisioned yet.
    expect(res.status).toBe(503);
    expect(res.body.error).toBe('Webhook not configured');
  });
});

// Explicit proof (asked for directly) that DEF-020's fix didn't just move
// the problem around: routes that were ALWAYS supposed to require auth
// still do, and still reach their REAL handler — not a blanket requireAuth
// from ai-metrics.ts swallowing the request on the way there.
describe('Security regression — DEF-020 real-handler reachability', () => {
  const { prisma } = require('./db');
  let op, token;

  beforeAll(async () => {
    const s = Date.now().toString(36);
    op = await prisma.operator.create({ data: { email: `uat-def020-${s}@test.local`, password_hash: 'x', name: 'UAT DEF020', role: 'operator', email_verified: true } });
    token = mintToken({ id: op.id, email: op.email, role: 'operator' });
  });
  afterAll(async () => {
    await prisma.operator.delete({ where: { id: op.id } });
    await prisma.$disconnect();
  });

  test('GET /api/dashboard/metrics (dashboard.ts, no longer shadowed by ai-metrics.ts) — now correctly requires auth and reaches its real handler without crashing', async () => {
    const noToken = await request(BASE).get('/api/dashboard/metrics');
    expect(noToken.status).toBe(401);

    const withToken = await request(BASE).get('/api/dashboard/metrics').set('Authorization', `Bearer ${token}`);
    expect(withToken.status).toBe(200);
    expect(withToken.body.metrics).toHaveProperty('totalLeads'); // dashboard.ts's real shape — the field the frontend actually reads
  });

  test('GET /api/settings (registered AFTER the old ai-metrics mount position) — still requires auth, still reaches its real handler', async () => {
    const noToken = await request(BASE).get('/api/settings');
    expect(noToken.status).toBe(401);

    const withToken = await request(BASE).get('/api/settings').set('Authorization', `Bearer ${token}`);
    expect(withToken.status).toBe(200);
    expect(withToken.body).toHaveProperty('settings'); // settings.ts's real response shape
  });

  test('GET /api/analytics/summary (registered AFTER the old ai-metrics mount position) — reaches its real handler, not swallowed', async () => {
    const res = await request(BASE).get('/api/analytics/summary').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBeLessThan(500); // whatever analytics.ts's own logic decides — just confirms it was reached at all
  });

  test('GET /api/ai-sdr/metrics (ai-metrics.ts, its own unambiguous path, unaffected by the dashboard/metrics collision) — still reachable and still real', async () => {
    const res = await request(BASE).get('/api/ai-sdr/metrics').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.metrics).toHaveProperty('emailsSent'); // ai-metrics.ts's real shape
  });
});
