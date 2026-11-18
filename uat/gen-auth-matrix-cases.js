// Generates the "hit every route without a token / with an expired token /
// with another role's or another tenant's token" test cases directly from
// uat/results/route-matrix.csv, so no route is missed or hand-typed wrong.
const fs = require('fs');
const path = require('path');

const csv = fs.readFileSync(path.join(__dirname, 'results', 'route-matrix.csv'), 'utf8').trim().split('\n');
const rows = csv.slice(1).map((line) => {
  const [method, p, source_file, lineNo, authRequired] = line.split(',');
  return { method, path: p, source_file, lineNo, authRequired: authRequired === 'true' };
});

const ADMIN_ONLY_FILES_PREFIXES = [
  { file: 'queue.ts', always: true }, // whole router requireRole(['admin'])
];
const ADMIN_ONLY_EXACT = [
  { method: 'POST', path: '/api/execution/trigger' },
];

function isAdminOnly(r) {
  if (ADMIN_ONLY_FILES_PREFIXES.some((x) => x.file === r.source_file && x.always)) return true;
  return ADMIN_ONLY_EXACT.some((x) => x.method === r.method && x.path === r.path);
}

// Path params that represent an ownable resource worth an IDOR/tenant check.
const TENANT_PARAM_RE = /:id|:clientId|:campaignId|:workflowId|:jobId|:conversationId/;

const PUBLIC_BY_DESIGN = new Set([
  'GET /api/plans',
  'GET /api/tools',
]);

// webhook/stripe/auth-pre-login routes are intentionally public and covered
// by their own dedicated test cases elsewhere, not this JWT matrix. NOTE:
// GET /api/auth/google/callback is deliberately NOT in this list — it was
// wrongly excluded here before (see corrected review notes), gets its own
// explicit rows below instead.
const SKIP_FILES = new Set(['webhooks.ts', 'inbox-webhooks.ts', 'stripe-webhook.ts']);
const SKIP_EXACT = new Set([
  'POST /api/auth/register', 'POST /api/auth/login', 'POST /api/auth/2fa/login-verify',
  'GET /api/auth/google', 'GET /api/auth/verify-email',
  'POST /api/auth/resend-verification',
]);

// Routes already CONFIRMED live-broken get P0 — everything else generated
// here is a passing regression guard, which is P1 at most, per the review
// correction: P0 is reserved for confirmed-open defects and release-blocking
// business flows, not generic "this correctly 401s" checks.
// POST /api/nodes/test-nodes (DEF-001) and GET /api/auth/google/callback
// (DEF-002) are now BOTH fixed — removed from this set. test-nodes is gone
// from route-matrix.csv entirely (route deleted); google/callback no longer
// needs a defect callout here (its real, correct behavior for a no-param
// call is a 302 redirect, covered by its own dedicated test in
// security-regression.test.js, not this generic P0/P2 auth-matrix row).
const CONFIRMED_OPEN_DEFECT = new Set([]);

let out = [];
let n = 1;
const mkId = (mod) => `AUTH-${String(n++).padStart(3, '0')}`;

for (const r of rows) {
  const key = `${r.method} ${r.path}`;
  if (SKIP_FILES.has(r.source_file) || SKIP_EXACT.has(key)) continue;

  const mod = r.source_file.replace('.ts', '');

  // Everything generated here lives in one consolidated module/suite per
  // the review correction, regardless of which source file the route came
  // from — traceability back to the source file is kept in the Steps text.
  const SUITE = 'Security regression';

  if (PUBLIC_BY_DESIGN.has(key)) {
    out.push({
      id: mkId(mod), module: SUITE, scenario: `${key} is public by design — confirm it works with NO token and returns only non-sensitive catalog data`,
      role: 'None (anonymous)', preconditions: `Source: ${r.source_file}. Server running, no Authorization header sent`,
      steps: `Call ${key} with no Authorization header`, data: 'n/a',
      expected: '200, body contains only public catalog/plan data, no per-client or per-operator fields. CONFIRMED (Phase 3 live run).',
      priority: 'P2', type: 'Security/Auth',
    });
    continue;
  }

  if (!r.authRequired) {
    const isConfirmedOpen = CONFIRMED_OPEN_DEFECT.has(key);
    out.push({
      id: mkId(mod), module: SUITE, scenario: `${key} should require auth — currently has no auth check in source`,
      role: 'None (anonymous)', preconditions: `Source: ${r.source_file}. Verify whether this exact resolved path is shadowed by an earlier-mounted authenticated router (confirmed true for GET /api/dashboard/metrics — see DEF-005, downgraded to Low/dead-code)`,
      steps: `Call ${key} with no Authorization header`, data: 'n/a',
      expected: isConfirmedOpen
        ? "401 expected; CONFIRMED live (Phase 3) that it's actually 200 — this is DEF-001, open and live"
        : '401 expected unless confirmed shadowed/unreachable (dead code) or confirmed intentionally public — see DASH-002 for the one case already resolved this way',
      priority: isConfirmedOpen ? 'P0' : 'P2',
      type: 'Security/Auth',
    });
    continue;
  }

  // Auth-required route: no token — passing regression guard unless noted otherwise
  out.push({
    id: mkId(mod), module: SUITE, scenario: `[Regression guard] ${key} with NO Authorization header`,
    role: 'None (anonymous)', preconditions: `Source: ${r.source_file}. Should be rejected before reaching any handler logic`,
    steps: `Call ${key} (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header`, data: 'n/a',
    expected: '401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).', priority: 'P1', type: 'Security/Auth',
  });

  // Auth-required route: expired/invalid token — passing regression guard
  out.push({
    id: mkId(mod), module: SUITE, scenario: `[Regression guard] ${key} with an EXPIRED or malformed JWT`,
    role: 'Expired/invalid token', preconditions: `Source: ${r.source_file}. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token`,
    steps: `Call ${key} with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT`, data: 'n/a',
    expected: '401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).', priority: 'P1', type: 'Security/Auth',
  });

  if (isAdminOnly(r)) {
    out.push({
      id: mkId(mod), module: SUITE, scenario: `[Regression guard] ${key} called by a non-admin operator token`,
      role: 'operator', preconditions: `Source: ${r.source_file}. Real operator-role test user`,
      steps: `Call ${key} with a valid operator (non-admin) token`, data: 'n/a',
      expected: '403 Forbidden. CONFIRMED passing (Phase 3 live run).', priority: 'P1', type: 'Security/Auth',
    });
  }

  if (TENANT_PARAM_RE.test(r.path)) {
    const covered = ['/api/campaigns/:id', '/api/workflows/:id', '/api/clients/:id'].includes(r.path);
    out.push({
      id: mkId(mod), module: SUITE, scenario: `[${covered ? 'Regression guard, executed' : 'Designed, not yet executed'}] ${key} called with ANOTHER operator's token against operator A's resource id (IDOR check)`,
      role: 'operator (tenant B)', preconditions: `Source: ${r.source_file}. Two real operators (A, B), each with their own client; A owns the resource under test`,
      steps: `As operator B, call ${key} substituting operator A's real resource id in the path`, data: "Operator A's real id for the relevant path param",
      expected: covered
        ? "404/403, never operator A's data or a successful write — CONFIRMED passing (api-tests/idor.test.js, Phase 3 live run)"
        : "404 (preferred) or 403 expected — NOT yet executed; real fixtures only built for Campaign/Workflow/Client this pass (see 03-manual-checklist.md)",
      priority: covered ? 'P1' : 'P2', type: 'Security/IDOR',
    });
  }
}

const header = 'ID,Module,Scenario,Role,Preconditions,Steps,Test data,Expected result,Priority,Type\n';
const esc = (s) => `"${String(s).replace(/"/g, '""')}"`;
const body = out.map((r) => [r.id, r.module, r.scenario, r.role, r.preconditions, r.steps, r.data, r.expected, r.priority, r.type].map(esc).join(',')).join('\n');
fs.writeFileSync(path.join(__dirname, 'results', 'auth-matrix-cases.csv'), header + body + '\n');
console.log(`Generated ${out.length} auth-matrix test cases -> uat/results/auth-matrix-cases.csv`);
