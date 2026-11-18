# Phase 3 execution summary (revised after review)

Backend under test: local, `EXECUTION_MODE=mock` and `GROQ_API_KEY` unset (both overridden at process launch only, `.env` itself untouched).

## Methodology fix (see UAT-REPORT.md "Methodology correction" for the full explanation)
The original auth-matrix asserted leniently on known-gap routes and silently excluded `GET /api/auth/google/callback` under the wrong exemption bucket, which is why it reported "all passing" despite two live Critical defects. Both are now real, failing assertions in `security-regression.test.js` (renamed from `auth-matrix.test.js`), consolidated into its own "Security regression" module/suite per the review.

## Automated — ran successfully

**`security-regression.test.js`**: **308/311 passing, 3 correctly failing** (the 3 failures ARE the confirmed-open defects, by design):
- DEF-001 (`POST /api/nodes/test-nodes`, no token): expected 401, got 200.
- DEF-002 (`GET /api/auth/google/callback`, no token, generic sweep): expected 401, got 302.
- DEF-002 (`GET /api/auth/google/callback?code=mock_code_demo`, dedicated check): expected no token in the redirect, got a real one.
- All 255 other auth/role/signature checks pass, including the corrected webhook-signature checks (now real assertions, not lenient logging) and the new DEF-012 Stripe-placeholder documentation case (asserts the actual, risky current behavior rather than wrongly treating it as a safe contrast case).

**`idor.test.js`** (6/6 passing): Campaign/Workflow/Client cross-tenant checks hold, confirmed live with real two-operator fixtures.

**`functional-p0.test.js`** (6/6 passing) — NEW this pass, real business-flow execution:
- CAMP-003/005: draft creation and persistence.
- APPR-001: submit → self-approve happy path.
- EXECQ-002: admin trigger call provably does not touch another operator's approved campaign.
- Journey 2 (DEALS-001 / WF-004 / JOURNEY-002): creating a real Deal fires only the workflow configured for `deal_created`, not one configured for `deal_updated`, on the same client.
- DEALS-003: a real stage-change PUT persists.

**Ad-hoc verification → new confirmed defect**: while reading `routes/deals.ts` for the Deals expansion, `PUT /deals/:id` has **no ownership check at all** (unlike every other mutating route in the app). Verified live: an unrelated operator successfully changed another operator's deal from `New Lead` to `Closed`, 200 OK, real DB write. Logged as **DEF-013** (new, High, confirmed), `DEALS-002` escalated to P0.

## Written but NOT run — per your explicit instruction
**`security.test.js`** — not touched this pass. Precise audit (what it hits, how much, read/write, localhost-only) is in the chat response and `03-manual-checklist.md` §0. Headline: its cleanup hook (`operator.deleteMany({ where: { email: { contains: '@example.com' } } })`) is broken — it would try to delete the real, pre-existing `demo@example.com` account (which has a real attached Client from 2026-06-12), hit the same foreign-key error observed live during this pass, and because Prisma's `deleteMany` runs as one statement, the whole delete fails atomically — meaning none of its own created rows (`node-test@example.com`, the `google.user.*` accounts) get cleaned up either. `security-regression.test.js` does not have this bug (fixed: never attempts to delete `demo@example.com`).

## Cleanup note
`security-regression.test.js`'s DEF-002 tests create real rows (`node-test@example.com` + its Client via DEF-001's test-nodes call, and fresh `google.user.*@example.com` accounts via the mock-bypass sweep) with no cleanup hook of their own (deliberately — the file never touches `demo@example.com`, see the methodology fix above). After the run, found 1 `node-test@example.com` (timestamped today — ours, deleted along with its Client/Campaigns) and 3 `google.user.*@example.com` accounts (timestamped **2026-06-19**, before this session — real pre-existing artifacts of someone else actually exercising this bypass months ago, left untouched).

## Not attempted this pass
Playwright/UI automation (none was installed or run — a scope decision flagged explicitly, not a silent gap); most of Leads/Tools/Clients/Inbox/Billing/Dashboard/Playbooks' hand-authored cases beyond what the IDOR and functional-P0 suites happened to cover; Journeys 1, 3, 4 (all need either a real/mocked LLM plan response or a multi-step mocked provider send sequence neither built nor run this pass).
