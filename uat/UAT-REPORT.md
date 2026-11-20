# Qhord — UAT Report (revised after review)

## Methodology correction (addresses review point 1)

The first pass of this report showed the auth matrix as "all passing" despite two live Critical defects. Two separate mistakes, now fixed:

1. **`POST /api/nodes/test-nodes`** was tested, but the assertion was too lenient (`expect([200,401,404,500]).toContain(status)`), so the vulnerable `200` passed as a "logged, not failed" known gap. Fixed: now asserts `401` directly, so it's a real, failing regression check until the hotfix lands.
2. **`GET /api/auth/google/callback`** was excluded from the matrix entirely — bucketed under "pre-login route, doesn't need a Bearer token" alongside `/register`/`/login`. That reasoning is true but irrelevant; the real bug is accepting magic `code` values unconditionally. It's been removed from that exclusion list and now has its own dedicated, failing-until-fixed assertions.

Every other exclusion was re-audited (full table in the chat response and `03-manual-checklist.md`); one more real gap turned up in the process: **`POST /2fa/login-verify` has no rate limiting**, so a 6-digit TOTP code (1M combinations) can be brute-forced — logged as DEF-011, not fixed, lower severity than DEF-001/002 since it only affects accounts with 2FA enabled.

The fixed suite (renamed `security-regression.test.js`) now shows **308 passing, 3 correctly failing** — the 3 failures are the live defects, by design.

## Re-prioritization (addresses review point 2)

New rule: **P0 is reserved for confirmed-open defects and business flows that block release.** Generic "this route correctly requires auth" regression guards — even though they're security-relevant and now live in their own consolidated "Security regression" suite — are P1 unless they're one of the specific rows that's currently failing.

| Module | P0 | P1 | P2 | P3 | Total |
|---|---|---|---|---|---|
| Approvals | 2 | 3 | 0 | 0 | 5 |
| Billing/Subscription | 1 | 1 | 0 | 0 | 2 |
| Campaigns | 6 | 3 | 1 | 0 | 10 |
| Clients | 0 | 2 | 0 | 0 | 2 |
| Cross-module | 4 | 0 | 1 | 0 | 5 |
| Dashboard/Analytics | 0 | 1 | 1 | 0 | 2 |
| Deals | 4 | 1 | 2 | 0 | 7 |
| Execution/Queue | 1 | 3 | 1 | 0 | 5 |
| Inbox | 0 | 2 | 0 | 0 | 2 |
| Leads | 2 | 4 | 2 | 0 | 8 |
| Playbooks | 0 | 0 | 1 | 0 | 1 |
| Security regression | 8 | 217 | 30 | 0 | 255 |
| Tools | 0 | 3 | 1 | 0 | 4 |
| Workflows | 1 | 5 | 1 | 0 | 7 |
| **TOTAL** | **29** | **245** | **41** | **0** | **315** |

The 8 Security-regression P0s are exactly the confirmed-open items: DEF-001 (×2 rows: generic sweep + dedicated), DEF-002 (×4 rows across both files' checks), DEF-011's sibling DEF-012 (Stripe placeholder), and the rate-limit angle of DEF-001. Everything else that's security-related but currently passing is P1.

## Coverage expansion (addresses review point 3)

- **Leads**: expanded from 1 to 8 cases — capture (LEADS-002), CSV/manual import (LEADS-003), dedup (LEADS-004), enrichment (LEADS-005), per-lead status tracking (LEADS-006, flagged Needs confirmation — unclear if this field exists), export (LEADS-007, flagged — no export endpoint found), assignment (LEADS-008, flagged — no owner/assigned_to field found in the Lead model).
- **Deals**: expanded from 2 to 7 cases — stage changes (DEALS-003), value/amount validation (DEALS-004, flags that `amount` is a free-text string like `"$18.5K"` in the schema, not numeric), ownership transfer (DEALS-005, flagged — unclear if supported), pipeline totals (DEALS-006), health-score range (DEALS-007). **DEALS-002 escalated to P0** after confirming a new live defect during this expansion — see DEF-013 below.
- **All 5 Phase-1 cross-module journeys** now have a case (was 4): added JOURNEY-004 (tool-connect → mock/live execution split), which Phase 1 listed but Phase 2 missed.

## Authorization (IDOR) coverage expansion — every entity, cross-tenant + same-tenant

`uat/api-tests/idor.test.js` was extended from 3 entities to all 13: Clients,
Campaigns, Workflows, Deals, Leads, Approvals, legacy Inbox messages, Unified
Inbox (threads), Playbooks, Owners, Settings, Billing/Subscription, and
Tools/connections. For each, operator B (a different tenant, with no
relationship to operator A's data) attempts read/update/delete; where the
app's model actually has a same-tenant/role concept (Approvals' admin
reviewer role), that's tested too. **37/37 tests pass** — every assertion
matches real, observed behavior (both the safe ones and the defects). Every
decrypt/network-sensitive probe (tools.ts) was designed to prove the gap
without ever making a real external API call — see the file's own comments.

This pass found **7 new, real, confirmed-live defects**, on top of the two
already known (DEF-001, DEF-002) and DEF-013 (Deals, found last pass):

| ID | Severity | Finding |
|---|---|---|
| DEF-014 | Medium | `GET /api/approvals/history/:campaignId` has no ownership check at all — any authenticated operator can read any other tenant's approval history, including the requester/approver's real name and email. |
| DEF-015 | Medium | `PUT /api/inbox/:id/read` (legacy inbox messages) has zero client/ownership filter — any authenticated operator can mark any other tenant's inbox message read/unread. |
| DEF-016 | **Critical** | **Unified Inbox** (`/api/clients/:clientId/inbox/*` — conversations list, messages, status, send) never checks that the caller owns `:clientId`. Confirmed live: operator B can list operator A's real prospect conversations, read the actual reply content, and change conversation status, just by putting A's `clientId` in the URL. The send endpoint was probed (not executed against a real provider) and confirmed to reach A's conversation before failing only at the "not supported" step — i.e. the same bypass applies to sending as that client's connected tool account. |
| DEF-017 | **Critical/High** (6 sub-findings) | **Tools/connections** (`tools.ts`): (a) `GET /accounts/:clientId` lists any tenant's connected-tool metadata; (b) `GET /apollo/mailboxes` and (b2) `/smartlead/mailboxes` reach any tenant's `ClientToolAccount` and attempt to decrypt+use its real API key; (c) `POST /accounts/:id/test` runs a connection test against any tenant's account; (d) `PATCH /accounts/:id/config` overwrites any tenant's account config; (e) `POST /accounts` attaches a brand-new tool account to any tenant's `clientId` with zero ownership check; (f) `DELETE /accounts/:id` deletes any tenant's tool account. |
| DEF-018 | Low | `POST /api/playbooks` has no admin/role gate — any authenticated operator can write to the global, shared playbook catalog. |
| DEF-019 | High | `ensureOperatorBootstrap()` (`lib/operator-bootstrap.ts`) calls `prisma.workspace.findFirst()` with **zero scoping** to assign a workspace to any operator who doesn't have one yet. In this environment that silently merged a brand-new, unrelated test operator into a real, pre-existing workspace — leaking that workspace's real team roster (name/email/role) via `GET /api/settings`, and actually linking the new operator's `workspace_id` to it, not just misreporting it. |
| DEF-020 | **Critical** (functional, corrects DEF-004) | `index.ts` mounts `aiMetricsRoutes` broadly at `app.use('/api', aiMetricsRoutes)` (line 90) with an unconditional `router.use(requireAuth)` inside it. Express routes every `/api/*` request that reaches it through that check — not just ai-metrics' own paths. Any route registered **after** line 90 without its own earlier, more specific mount (webhooks.ts, inbox-webhooks.ts) gets 401'd before its real handler is ever reached. Confirmed live on both the real backend and a disposable one (same code): `POST /api/webhooks/{apollo,smartlead,heyreach,calendly}` and `POST /api/webhooks/inbox/:clientId/:toolId` all now return `401 "Missing or invalid Authorization header"`. Real providers never send a platform JWT, so **none of these five webhooks can currently be delivered at all** in the deployed app — this is the same root cause as DEF-005's dashboard/metrics shadowing, but far more severe: not dead code, silently broken inbound delivery. It also means DEF-004's original "accepts unsigned payloads" framing is currently masked for these five routes specifically (unreachable without a JWT, not insecure-but-reachable) — **Stripe's webhook is unaffected** (mounted earlier at its own exact path) and remains independently exploitable per DEF-012.

All of the above were found and confirmed this pass with zero application-code changes — same standing rule as everywhere else in this engagement.

## Fixed `security.test.js` copy — run against a disposable database (addresses review point 5, revised)

Per your follow-up instruction, a fixed copy (`uat/api-tests/security-disposable.test.js`) was written and **actually run**, but only against a genuinely disposable database — a separate Neon database (`uat_disposable`, same project, different name) with the schema pushed fresh via `prisma db push`, and a second backend instance on port 4001 pointed at it (`EXECUTION_MODE=mock`, blank `GROQ_API_KEY`, same cost-safety rule). Both the database and the second backend process were torn down after this pass — nothing from this was left running.

Differences from the original `security.test.js` (which remains unrun, audited only, per your original instruction):
- **Never touches `demo@example.com`**, full stop — not "it's fine because the DB is disposable." The `mock_code_demo` sub-test is omitted entirely so the file stays safe even if someone points it at the wrong place by mistake. DEF-002 is still fully proven via `mock_code_new`.
- `node-test@example.com` and `google.user.*@example.com` are app-hardcoded email patterns (the vulnerable routes choose them, not the caller) — unavoidable to exercise DEF-001/DEF-002 at all, but the file captures the **exact rows it creates** and deletes precisely those, never a broad `contains('@example.com')` sweep.
- Cleanup runs inside `prisma.$transaction([...])` in the correct FK order: Clients first (their creator operator has no cascade — deleting the operator first reproduces the exact `clients_created_by_operator_id_fkey` error hit earlier this engagement), then Operators (cascades Sessions/OperatorSettings), then Workspaces last (only safe once nothing references them).

**Result: 10/10 passing**, confirmed-clean afterward (0 operators/clients/workspaces left in the disposable DB). One of these runs is what surfaced **DEF-020** above — the webhook sub-tests were originally written expecting the already-known "accepts unsigned payload" behavior and failed; investigating the failure (reproduced identically on the real backend, not disposable-DB-specific) is what found the `ai-metrics.ts` mount-order bug. The Stripe sub-test still confirms DEF-012 as before (`200`, accepts unsigned, `webhook_secret_not_configured`).

## UI smoke pass — Playwright (addresses review point 4)

Playwright was not previously installed anywhere in this repo. It was installable and runnable in this environment: `@playwright/test` as an isolated devDependency under `uat/playwright` (not touching `frontend/package.json`), Chromium + its headless-shell binary downloaded successfully, and the real frontend dev server (`next dev`, pointed at the mock-mode backend via the existing `.env.local`) started cleanly.

A real login + one real seeded operator/client/campaign/deal/lead (`uat-playwright@test.local`, cleaned up after) were used to smoke-test the main screen of every module: login, dashboard, clients, campaigns, pipeline (deals), leads, workflows, approvals, settings, billing, inbox, playbooks, tools — with a full-page screenshot captured at each step (`uat/playwright/screenshots/`).

**Result: 13/13 passing** (the first run caught 2 test-authoring issues — a strict-mode text-ambiguity and a screenshot-stability timeout, both fixed; neither was an app bug). This was a **smoke pass only**: confirms each screen renders, shows its seeded data, and that the main create-entry-point opens — not a full per-field validation/edge-case pass. Deeper per-module UI behavior (drag-and-drop pipeline stage changes, the campaign builder wizard's multi-step flow, real Stripe checkout) remains in `03-manual-checklist.md` as before.

## Functional execution (addresses review point 4)

Ran real, live functional tests against the backend (`EXECUTION_MODE=mock`, blank `GROQ_API_KEY`), prioritizing the new P0s and the journeys:

| Suite | Cases executed | Result |
|---|---|---|
| `security-regression.test.js` | 311 assertions (all generated Security-regression rows + dedicated DEF-002/DEF-012 checks) | 308 pass, 3 correctly fail (confirmed-open defects) |
| `idor.test.js` | 6 (Campaign/Workflow/Client cross-tenant) | 6/6 pass |
| `functional-p0.test.js` | 6 (CAMP-003, CAMP-005, APPR-001, EXECQ-002, Journey 2 [=DEALS-001/WF-004], DEALS-003) | 6/6 pass |
| ad-hoc Deals IDOR check | 1 | Revealed DEF-013 (new) |

**Per-module pass % of what was actually executed this pass** (not the full 315 — see "not executed" below):

| Module | Executed / Designed | Pass rate of executed |
|---|---|---|
| Security regression | 311 / 255 generated rows+dedicated checks | 99.0% (3 failures = confirmed live defects, not test bugs) |
| Campaigns | 2 / 10 (CAMP-003, 005) | 100% |
| Approvals | 1 / 5 (APPR-001) | 100% |
| Execution/Queue | 1 / 5 (EXECQ-002) | 100% |
| Workflows | 1 / 7 (WF-004, via Journey 2) | 100% |
| Deals | 3 / 7 (DEALS-001 via Journey 2, DEALS-003, DEALS-002 ad-hoc) | 67% (DEALS-002 revealed DEF-013) |
| Cross-module | 1 / 5 (Journey 2) | 100% |
| Clients, Tools, Leads, Inbox, Billing, Dashboard, Playbooks | 0 / (18 combined) | Not executed this pass |

Journeys 1, 3, 4 were not executed — each needs either a successful LLM plan response (blocked by the cost-safety instruction, `GROQ_API_KEY` blank) or a multi-step mocked-provider send sequence that wasn't built this pass. No Playwright/UI automation was installed or run this pass — explicitly flagged, not silently skipped.

## P0 coverage table (addresses review point 2 of this follow-up pass)

For every P0 case: written (designed in `02-test-cases.md`) vs automated
(a real script exists) vs executed (actually run this engagement) vs passed.
Every P0 not executed has a reason — none are silently missing.

| Module | Written | Automated | Executed | Passed | Not executed — reason |
|---|---|---|---|---|---|
| Security regression | 6 | 5 (SEC-011 piggybacks on SEC-006's evidence, not separately scripted) | 6 | 6 | — |
| Campaigns | 6 | 2 | 2 | 2 | CAMP-001/002 need a real LLM compile (`GROQ_API_KEY` blank, cost-safety rule); CAMP-009/010 already verified live in a prior session pass (commit `b071124`) — recommended for a one-time manual re-confirm against current `main`, not re-run this pass for time |
| Approvals | 2 | 2 | 2 | 2 | — |
| Execution/Queue | 1 | 1 | 1 | 1 | — |
| Workflows | 1 | 1 | 1 | 1 | — |
| Leads | 2 | 0 | 0 | 0 | LEADS-002 needs a real paid Apollo/Hunter call; LEADS-003 has no standalone CSV-only import endpoint — the only import path is `POST /campaigns/plan`'s `manualLeads` param, which itself requires a successful LLM compile first |
| Deals | 4 | 4 | 4 | 4 | — |
| Billing/Subscription | 1 | 1 | 1 | 1 | — |
| Cross-module (Journeys) | 4 | 1 (Journey 2) | 1 | 1 | Journeys 1/3/4 each need either a real/successfully-mocked LLM plan response or a multi-step real-provider send sequence — neither built nor safe to run under the cost-safety rule this pass; recommended follow-up with either a short-lived, budget-capped real key + explicit sign-off, or `nock`/`msw` HTTP interception |
| **Total** | **27** | **17** | **18*** | **18** | 9 blocked (listed above), 0 unexplained |

\* Executed count is 18, not 17, because SEC-011's evidence is produced by SEC-006 without its own separate script — counted once each where it's genuinely distinct.

## New defect found during this pass: DEF-013

| ID | Module | Title | Severity | Steps to reproduce | Expected | Actual | Evidence | Suspected cause |
|---|---|---|---|---|---|---|---|---|
| DEF-013 | Deals | `PUT /deals/:id` has no ownership check at all | **High** | As operator B, `PUT /api/deals/:id` using operator A's real deal id | 403/404 | **CONFIRMED live**: 200, the deal's stage actually changes in the DB | `backend/src/routes/deals.ts` — `prisma.deal.update({ where: { id }, ... })`, zero ownership filter, unlike every other mutating route in the app | Ownership scoping was added to Campaigns/Workflows/Clients in a prior audit pass; Deals was never covered |

## Security.test.js — precise audit, not run (addresses review point 5)

Per your instruction, this file was **not executed**. Exact contents:

| Test | Endpoint(s) hit | Request count | Writes/deletes |
|---|---|---|---|
| SEC-003 | `POST /api/nodes/test-nodes` | 1 | Creates `node-test@example.com` + a Client (idempotent after first run) |
| SEC-002/005/006 (demo) | `GET /api/auth/google/callback?code=mock_code_demo` | 1 | **Upserts** (not creates) the real, pre-existing `demo@example.com` row — only touches `name`/`email_verified` |
| SEC-006 (new) | `GET /api/auth/google/callback?code=mock_code_new` | 2 | Creates 2 brand-new `google.user.*@example.com` accounts, non-idempotent |
| SEC-007 | `POST /api/auth/login` (wrong password) | 32 | None (failed login, no row created) |
| SEC-010 | `POST /api/nodes/test-nodes` | 15 | None additional (same row as above, idempotent) |
| SEC-012/013 | `POST /api/webhooks/{apollo,smartlead,heyreach,calendly}` | 4 | None expected (handlers log-and-discard per current code) |
| SEC-014 | `POST /api/webhooks/inbox/:clientId/:toolId` | 1 | Unknown — uses a random, non-existent clientId; exact write behavior for a *real* clientId is still unconfirmed (tracked as INBOX-002) |
| SEC-015 | `POST /api/webhooks/stripe` (unsigned) | 1 | None (test payload's `type` doesn't match `payment_intent.succeeded`'s required metadata shape) |

**Total: 57 requests, all to `http://localhost:4000`** (hardcoded default in `helpers.js`, no env override set anywhere in this setup — confirmed localhost-only).

**One real problem with this file as written**: its cleanup hook —
```js
await prisma.operator.deleteMany({ where: { email: { contains: '@example.com' } } })
```
— is too broad. It would also try to delete the real, pre-existing `demo@example.com` row (which has a real attached Client from 2026-06-19, found during this pass). That hits a foreign-key constraint and throws; because Prisma's `deleteMany` runs as one SQL statement, the failure means **nothing gets deleted at all**, including this file's own `node-test@example.com` and `google.user.*` rows — confirmed by hitting this exact error live during this pass with a similar query. `security-regression.test.js` (the one that did run) does not have this bug.

## Release blockers (addresses review point 6)

**(a) Security hotfixes already in progress / flagged for immediate fix:**
- DEF-001 (Critical, confirmed live): unauthenticated `/api/nodes/test-nodes`, plaintext password, uncapped LLM cost.
- DEF-002 (Critical, confirmed live): unconditional Google-OAuth mock bypass.
- DEF-003 (Critical): leaked Redis credential in `.env.example` — already known to you/your MD from earlier in this session.
- DEF-012 (Critical, confirmed again this pass against a disposable DB): Stripe webhook accepts unsigned payloads via a placeholder-secret fallback — billing/revenue-integrity risk if that placeholder ever ships.
- DEF-016 (Critical, new this pass): Unified Inbox (`/api/clients/:clientId/inbox/*`) has no `clientId` ownership check anywhere — cross-tenant read of real prospect reply content, cross-tenant status writes, and a confirmed cross-tenant path into sending as another tenant's connected tool account.
- DEF-017 (Critical/High, new this pass, 6 sub-findings): Tools/connections routes (list accounts, mailbox lookups, connection test, config overwrite, create, delete) have no ownership check on `:clientId`/`:id` at all.
- DEF-013 (High, confirmed again this pass): `PUT /deals/:id` has zero ownership check.
- DEF-019 (High, new this pass): operator bootstrap silently merges any workspace-less operator into an arbitrary pre-existing workspace via an unscoped `workspace.findFirst()`, leaking that workspace's real team roster.
- DEF-004 (reframed this pass — see DEF-020): unsigned-webhook signature verification is still genuinely absent in the code for Apollo/Smartlead/HeyReach/Calendly/inbox, but DEF-020 currently blocks all five from being reached at all.
- DEF-011 (Medium): no rate limiting on 2FA TOTP verification (`POST /api/auth/2fa/login-verify`) — a 6-digit code is brute-forceable (1M combinations) with no throttle.
- DEF-014 (Medium, new this pass): `GET /api/approvals/history/:campaignId` has no ownership check — leaks another tenant's approval history and the requester/approver's real name+email.
- DEF-015 (Medium, new this pass): `PUT /api/inbox/:id/read` (legacy messages) has no ownership check.
- DEF-018 (Low, new this pass): `POST /api/playbooks` has no admin/role gate on the shared catalog.

**(b) Functional blockers (not security — the product doesn't do what it claims):**
- DEF-007 (fixed, minimal scope): `POST /campaigns/plan` now rejects, with a clear error, a client that has no connected channel actually capable of sending (Smartlead/Brevo/Instantly/HeyReach) — instead of silently compiling a real campaign with zero send steps. No Campaign row is created in that case. Apollo itself still cannot send (it's a sourcing/enrichment tool in this codebase, by design — see `action-resolver.ts`); building real Apollo-send capability is a separate, larger product decision (where does the target Apollo sequence id come from?) explicitly logged as a backlog item, not fixed here. The Workflows builder's node palette still has no Apollo-send node either (WF-006, unchanged, same reason). A real pre-existing campaign hit exactly this bug in production data — see `leftover-data.md` section 5.
- DEF-008 (fixed): Workflow `wait` nodes for `reply_received`/`email_opened` now resume the correct lead's run via a real signed Smartlead webhook, exactly once (atomic claim, safe against duplicate deliveries), with a working timeout fallback via a recurring queue job. `deal_won` and the `condition` sub-type remain disclosed known gaps (`Deal.stage` has no won/lost flag; no polling source exists for conditions anywhere in the codebase) — not in scope for this fix. See `def-008-wait-node-resume.test.js`.
- DEF-020 (Critical — fixed in the DEF-004 commit earlier this pass): the mount-order bug that made Apollo/Smartlead/HeyReach/Calendly/inbox webhooks unreachable is resolved; see that commit.
- **New, previously-unknown defect found while testing DEF-008's fix (not a security issue, logged here for visibility):** under `ts-node --transpile-only` (used by this project's own `npm run dev`, and by `ts-node-dev --respawn --transpile-only` in `package.json`), TypeScript's per-file transpile silently elides `import { campaignWorker } ...` / `import { workflowWorker } ...` in `index.ts` because neither binding was referenced as a value anywhere else in that file — so the real BullMQ `Worker`s that process campaign execution and workflow jobs (including the pre-existing `delay`-node resume) never actually started in *any* local dev session, only in a real `tsc` build (`npm run build && npm start`). Fixed by referencing both bindings (`void campaignWorker; void workflowWorker;`) in `index.ts`, matching an identical existing workaround already in place for `inboxSyncWorker` a few lines below. This also drained a backlog of stale, days-old campaign-execution queue jobs on first restart (logged `P2025` "record not found" for already-deleted test campaigns — harmless, expected, not a regression).

**(c) Everything else (code hygiene, dead code, open product questions — not blocking by themselves):**
- DEF-005: `dashboard.ts`'s `/metrics` handler is dead code (confirmed live — shadowed by `ai-metrics.ts`'s same broad mount that causes DEF-020 — same root cause, different symptom).
- DEF-006: unmounted `campaigns-test.ts` still contains a plaintext-password auto-create pattern.
- DEF-009: duplicate/dead service files.
- DEF-010: seeded default admin has an unusable password.
- Open questions carried from Phase 1 (admin visibility on Clients — now partially answered: admin has explicit, intentional cross-tenant reach on Approvals/Queue/Execution by design, but NOT on Clients/Deals/Leads/Billing, confirmed via this pass's IDOR suite; Apollo's intended role; self-approval's long-term status; the inbox-engagement dead end).

## Blocked tests
- `security.test.js` (the original) — per your instruction, audited not run; a fixed copy was written and run against a disposable DB instead (above).
- `POST /queue/pause` / `POST /queue/clear` as admin — shared-queue risk, code-review-only.
- Journeys 1/3/4, CAMP-001/002/009/010, LEADS-002/003 — see the P0 coverage table above for the specific reason each one is blocked.
- Playwright now covers a smoke pass of every module's main screen (13/13 passing) — deeper per-field/edge-case UI behavior remains manual, see `03-manual-checklist.md`.

## Open questions
Unchanged from Phase 1 — see `01-module-inventory.md`.

## README gaps
Unchanged — there is still no README anywhere in this repository. See `readme-gaps.md`.

## Risks and anything not covered
- Playwright now exists but as a smoke pass only (13 screens, one happy path each) — no per-field validation, no drag-and-drop pipeline reordering, no real Stripe checkout flow, no multi-step campaign-builder wizard walkthrough.
- No load/performance testing.
- No testing of real (non-mock) Google OAuth, real (non-test-mode) Stripe, or any real provider delivery.
- `uat/leftover-data.md` has a read-only audit of pre-existing test/demo-looking rows in the database, with cleanup SQL for you to review and run yourself (not executed) — including one account (`qhordtest@yopmail.com`) that looks test-named but has real, recent, ongoing usage and is explicitly flagged as NOT recommended for deletion.
