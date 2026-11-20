# Leftover / test-looking data audit (read-only)

Ran 2026-11-18, read-only `SELECT`-equivalent Prisma queries only (via
`uat/api-tests/db.js`, the backend's own Prisma client against the real
`DATABASE_URL` — no writes). This is **not** a recommendation to delete
everything below — the "Ambiguous" section in particular looks like real
usage. Review before running any of the SQL. Nothing in this file has been
executed.

## 1. Confirmed byproducts of this UAT engagement's own test runs — safe

Two `Session` rows under the real, pre-existing `demo@example.com` operator,
both created by earlier runs of `uat/api-tests/security-regression.test.js`'s
DEF-002 check (`GET /api/auth/google/callback?code=mock_code_demo`, which
calls `createSession()` for whichever operator it upserts). `device_info` is
`"Unknown OS · Unknown Browser"` on both — consistent with an automated test
client, not a real browser login.

| table | id | created_at | note |
|---|---|---|---|
| sessions | `16e5657c-c45f-4f1c-a014-f574c6e6e03f` | 2026-11-18T06:56:14.251Z | from this engagement's security-regression.test.js run |
| sessions | `73bb5575-2062-499e-a1f4-bc08aa3b886f` | 2026-11-18T06:57:44.854Z | from this engagement's security-regression.test.js run |

This does **not** touch the `demo@example.com` operator or its real "Demo
Client" row (created 2026-06-12, pre-existing, has its own real data — not
part of this cleanup).

```sql
BEGIN;
DELETE FROM sessions WHERE id IN (
  '16e5657c-c45f-4f1c-a014-f574c6e6e03f',
  '73bb5575-2062-499e-a1f4-bc08aa3b886f'
);
COMMIT;
```

No other residue from this UAT engagement's own test files was found —
`uat-idor-*` / `uat-fn-*` operators, `UAT IDOR*`/`UAT FN*` clients, `UAT
probe*` playbooks, and `UAT*`-labeled tool accounts all came back empty,
confirming `idor.test.js`'s and `functional-p0.test.js`'s own `afterAll`
hooks cleaned up correctly. `node-test@example.com` (the DEF-001 live-proof
account from an earlier pass) is also gone — already cleaned in a prior
session.

## 2. Pre-existing, test/demo-named accounts (predate this UAT engagement — April/June/July 2026) — likely safe, but verify first

These were **not** created by anything in this session. They're flagged
because the email/client naming strongly suggests seed/demo/throwaway data
from earlier development, and their footprint is small (no real sends,
small or zero credit usage, no real-looking campaign content).

| operator email | operator id | created_at | client(s) | footprint |
|---|---|---|---|---|
| `e2etest@example.com` | `ca0ccd0d-84d7-410d-8d73-b4c97e9ad00b` | 2026-04-21 | "E2E Test Client" (`4d04bcd0-9af0-442f-924a-9cc32c18956c`) | 1 ClientToolAccount (apollo), no campaigns/workflows/deals/leads |
| `google.user.6076@example.com` | `651e5850-ed6a-474d-b821-0d53980d2c1a` | 2026-06-19 | none | 1 OperatorSettings, 1 solo Workspace (`6e61be70-e8fb-419d-b7e7-22d506469fab`, no other operator in it) |
| `google.user.7351@example.com` | `697b4083-e56a-49fa-8b33-6f1cf6135723` | 2026-06-19 | none | 1 OperatorSettings, 1 solo Workspace (`0763921d-0abb-4127-b67d-399dfbdd5ca6`) |
| `google.user.3281@example.com` | `cc0aa515-a6d4-49b9-b808-c0a69e069f96` | 2026-06-19 | none | 1 OperatorSettings, 1 solo Workspace (`e15c7e48-f1db-4bb8-9157-4ef6dcb32b0a`) |
| `test1@example.com` | `0f6aca93-ec62-49aa-8ea9-7ab51a347da7` | 2026-06-25 | "m" (`060924c7-3277-4645-8549-495fef59e2b2`) | 1 ClientCredit (balance 2000, untouched), 1 OperatorSettings |
| `demo2@example.com` | `3c2ccc25-c43a-442c-a3af-a15ec5e97545` | 2026-07-02 | none | 1 OperatorSettings |
| `yazirtest@gmail.com` | `cfc59000-2ba8-4355-86a5-d24feaff0e3c` | 2026-07-27 | none | 1 OperatorSettings |

The three `google.user.*@example.com` rows are the real, live artifacts of
someone (not this session) actually exercising the DEF-002 OAuth mock-bypass
back on 2026-06-19 — i.e. they're evidence of the defect being exploitable in
practice, not synthetic test fixtures. Worth keeping that in mind if you were
planning to cite "no evidence of real exploitation" anywhere — there is some.
Confirmed no other operator shares their auto-created workspaces, so deleting
the operator can safely take its solo workspace with it.

No `Notification` rows, no cross-operator campaign approvals, and no shared
workspaces were found for any of the above — each one's cleanup is fully
self-contained.

```sql
BEGIN;

-- Notifications first (no cascade from Operator — would block operator delete if any existed; none found, included for completeness/future-proofing)
DELETE FROM notifications WHERE operator_id IN (
  'ca0ccd0d-84d7-410d-8d73-b4c97e9ad00b', -- e2etest@example.com
  '651e5850-ed6a-474d-b821-0d53980d2c1a', -- google.user.6076@example.com
  '697b4083-e56a-49fa-8b33-6f1cf6135723', -- google.user.7351@example.com
  'cc0aa515-a6d4-49b9-b808-c0a69e069f96', -- google.user.3281@example.com
  '0f6aca93-ec62-49aa-8ea9-7ab51a347da7', -- test1@example.com
  '3c2ccc25-c43a-442c-a3af-a15ec5e97545', -- demo2@example.com
  'cfc59000-2ba8-4355-86a5-d24feaff0e3c'  -- yazirtest@gmail.com
);

-- Clients cascade-delete campaigns/steps/approvals/queue entries, leads,
-- deals (owner FK is ON DELETE SET NULL, not blocking), tool accounts,
-- inbox messages/conversations/messages, credits + transactions, execution
-- contexts and executions. Must run BEFORE deleting the operators, because
-- clients.created_by_operator_id has NO cascade (this is the exact
-- constraint that threw "clients_created_by_operator_id_fkey" earlier in
-- this engagement when an operator was deleted first).
DELETE FROM clients WHERE id IN (
  '4d04bcd0-9af0-442f-924a-9cc32c18956c', -- E2E Test Client
  '060924c7-3277-4645-8549-495fef59e2b2'  -- "m"
);

-- Operators cascade-delete their own sessions, operator_settings, and
-- client_owners automatically. workspaces is deleted separately below.
DELETE FROM operators WHERE id IN (
  'ca0ccd0d-84d7-410d-8d73-b4c97e9ad00b',
  '651e5850-ed6a-474d-b821-0d53980d2c1a',
  '697b4083-e56a-49fa-8b33-6f1cf6135723',
  'cc0aa515-a6d4-49b9-b808-c0a69e069f96',
  '0f6aca93-ec62-49aa-8ea9-7ab51a347da7',
  '3c2ccc25-c43a-442c-a3af-a15ec5e97545',
  'cfc59000-2ba8-4355-86a5-d24feaff0e3c'
);

-- Only deletes the google.user.* solo workspaces, and only if nothing else
-- ended up referencing them (re-checks the condition at run time rather
-- than trusting this file's earlier read).
DELETE FROM workspaces w
WHERE w.id IN (
  '6e61be70-e8fb-419d-b7e7-22d506469fab',
  '0763921d-0abb-4127-b67d-399dfbdd5ca6',
  'e15c7e48-f1db-4bb8-9157-4ef6dcb32b0a'
)
AND NOT EXISTS (SELECT 1 FROM operators o WHERE o.workspace_id = w.id);

COMMIT;
```

## 3. Ambiguous — real-looking usage, NOT recommended for deletion without manual review

| operator email | operator id | created_at | why it's ambiguous |
|---|---|---|---|
| `qhordtest@yopmail.com` | `b859e753-c07d-43a3-bcd7-73b5b41664b2` | 2026-07-06 | 36 real `Session` rows spanning **2026-08-26 through 2026-11-17** (yesterday, relative to today 2026-11-18) — i.e. logins right up to the present. 4 real-named clients ("Crayon Biz LLP 1", "Mesede", "Mesede Benz", plus one named "test"). 2 `ClientOwner` rows named **"Vasanth"** and **"nisha"** — real-looking people, not placeholders. The `qhordtest` email prefix looks test-like, but the activity pattern says this is someone's actual working account. |
| `test@test.com` / "Test Corp" | `ad5a5ad8-e7ff-41cf-bfff-47da583e276d` | 2026-06-29 | "Test Corp" client (`963a18d5-...`) has **26 campaigns** with realistic AI-generated names ("Find SaaS founders in California, enrich their company data..."), 4 real leads, 3 unified-inbox conversations, 13 tool-account connections (Apollo/Brevo/BetterContacts/Calendly/Smartlead/Anthropic), and a credit balance of 1958/2000 — i.e. 42 credits actually consumed by real campaign activity on 2026-07-03. This reads like a genuine exploratory/demo session of the real product, not disposable seed data. |

Recommend you personally confirm with whoever ran these before any deletion
— I'm not including SQL for this group. If you do want it cleaned up later,
the same pattern as section 2 applies (clients first, cascades most of it;
operators last), just substitute these ids.

## 4. Confirmed real — explicitly excluded, do not touch

- `demo@example.com` (`5e908339-ab9d-4864-a5ab-10a44c093116`) + its "Demo
  Client" — pre-existing, real, created 2026-06-12. Only its 2 test-generated
  `Session` rows (section 1) are being cleaned, not the operator or client.
- `vasanth-ct@yopmail.com` ("Vasanth") — a real operator discovered during
  this pass's DEF-019 check (see `UAT-REPORT.md`); not test data, not part of
  any cleanup here.

## 5. Campaigns that compiled with zero send-capable step (DEF-007 audit, read-only)

Ran 2026-11-20, read-only — scanned every non-`workflow_template` `Campaign`
row's `CampaignStep.tool_name` values against the real sending channels
(`smartlead`/`brevo`/`instantly`/`heyreach`). This is **not** a deletion
candidate list — these are real campaigns a real operator tried to build
that, before this pass's DEF-007 fix, would have silently never sent
anything. Kept here for visibility only; nothing below has been touched.

| campaign id | name | client | status | created_at | steps compiled |
|---|---|---|---|---|---|
| `c48bf3cd-4ee5-44d3-ade7-e798c9db9ab8` | "Campaign: Send 100 B2B leads from Apollo..." | Crayon Biz (`bfb472fe-9da6-4571-9738-d0ea56c031b2`) | draft | 2026-06-30 | only a `System` warmup/wait step — no real action step of any kind, let alone a send step |

Worth noting: this campaign's own name is almost a verbatim match for
`CreateCampaignModal.tsx`'s example placeholder text ("Send 100 B2B leads
from Apollo to Smartlead") — i.e. this looks like a real operator trying
exactly the flow DEF-007 was about, and silently getting nothing. 34 other
campaigns in the database all have at least one real send-capable step.
