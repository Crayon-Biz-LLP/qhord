# Qhord — UAT Test Cases (Phase 2)

Full machine-readable copy: [02-test-cases.csv](./02-test-cases.csv) (315 rows).

## Count per module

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

## All cases, grouped by module

### Approvals

**APPR-001** [P0 / Functional] — Operator self-approves their own campaign (the ONLY approval path actually used today — no admin accounts exist)
- Role: operator
- Preconditions: Draft campaign owned by operator exists
- Steps: POST /approvals/submit, then POST /approvals/review action=approve as the same operator
- Test data: campaignId
- Expected: Submit: 200, pending_approval. Approve: 200, status=approved

**APPR-002** [P1 / Security/IDOR] — [Regression guard] Non-owning non-admin operator cannot see or approve another's pending campaign
- Role: operator B
- Preconditions: Campaign pending approval under operator A
- Steps: GET /approvals/pending as B, POST /approvals/review as B on A's campaignId
- Test data: campaignId=<A's>
- Expected: GET /pending: absent from B's list. POST /review: 404

**APPR-003** [P1 / Functional] — Admin approves a different operator's campaign — currently a dormant code path (no admin accounts exist in the live DB today)
- Role: admin
- Preconditions: Admin role account created for this test only; campaign pending under a different operator
- Steps: GET /approvals/pending as admin; POST /approvals/review action=approve
- Test data: campaignId
- Expected: GET /pending includes it. Approve: 200, approved_by_operator_id=admin

**APPR-004** [P1 / Functional/State] — [State integrity] Re-submitting after an edit supersedes the stale pending approval
- Role: operator
- Preconditions: Campaign already has one pending CampaignApproval; edit+resubmit
- Steps: PATCH draft, then POST /approvals/submit again
- Test data: campaignId
- Expected: Old CampaignApproval.status='superseded', a new 'pending' one exists

**APPR-005** [P0 / Functional/Security] — Approving triggers execution of ONLY that campaign — regression guard for a previously-real, already-fixed cross-tenant execution bug
- Role: operator A + B
- Preconditions: Both A and B each have a separate 'approved' campaign queued beforehand (direct DB write to isolate the check)
- Steps: Approve A's pending campaign
- Test data: campaignId=A's
- Expected: Only A's campaign gets queued by this action; B's is untouched

### Billing/Subscription

**BILL-001** [P1 / Functional/Validation] — [Needs verification] consume-credits cannot drive a client's credit balance negative
- Role: operator
- Preconditions: ClientCredit.balance=2
- Steps: POST /subscription/consume-credits requesting 10
- Test data: {"amount":10}
- Expected: Confirm actual behavior — don't assume either way

**BILL-002** [P0 / Security] — create-checkout-session / create-payment-intent never trust a client-supplied amount for a real charge — core revenue-integrity business flow, now elevated given DEF-012
- Role: operator
- Preconditions: none
- Steps: Call with a tampered/very small amount param if the endpoint accepts one
- Test data: amount=0.01
- Expected: Server derives the real charge amount server-side from the plan/top-up definition

### Campaigns

**CAMP-001** [P0 / Functional] — Happy path: build a campaign with Smartlead or Brevo connected and selected (core business flow)
- Role: operator
- Preconditions: Client with a real (non-placeholder) Smartlead or Brevo ClientToolAccount connected; LLM client stubbed
- Steps: POST /campaigns/plan with a prompt selecting that channel; inspect generated CampaignStep rows
- Test data: prompt targeting a small persona
- Expected: A send step is present among the compiled steps

**CAMP-002** [P0 / Functional] — DEF-007 (confirmed, carried): Apollo-only campaign compiles with zero send step — core business flow silently does nothing
- Role: operator
- Preconditions: Client has ONLY Apollo connected and selected as the sole channel
- Steps: POST /campaigns/plan with Apollo as the only channel
- Test data: prompt selecting Apollo only
- Expected: Confirmed via code (manifest-builder.ts hasEmailSend): compiled steps contain only search/enrich actions, no send action — campaign will reach 'completed' having sent nothing

**CAMP-003** [P0 / Functional] — POST /campaigns/draft creates a real, owned campaign row (prerequisite for every other campaign flow)
- Role: operator
- Preconditions: none
- Steps: POST /campaigns/draft with a clientId the operator owns
- Test data: clientId=<owned>
- Expected: 201, campaignId returned, Campaign.status='draft'

**CAMP-004** [P1 / Security/IDOR] — [Regression guard] POST /campaigns/draft rejects a clientId the operator does not own
- Role: operator A
- Preconditions: Client belongs to operator B
- Steps: POST /campaigns/draft with clientId=B's client
- Test data: clientId=<not owned>
- Expected: 400 'Selected client not found for this operator'

**CAMP-005** [P0 / Functional] — PATCH /campaigns/:id/draft persists name and builderConfig (core to the builder actually working)
- Role: operator
- Preconditions: A draft campaign exists
- Steps: PATCH with a new name and builderConfig
- Test data: name="Real name"
- Expected: 200, re-fetching the campaign shows the new name/builderConfig persisted

**CAMP-006** [P1 / Functional/State] — [Edge case] PATCH /campaigns/:id/draft is rejected once no longer in draft status
- Role: operator
- Preconditions: Campaign has been submitted (status=pending_approval)
- Steps: PATCH the same campaign id
- Test data: any
- Expected: 400 'Only draft campaigns can be saved this way'

**CAMP-007** [P1 / Security/IDOR] — [Regression guard] Lead import/enrich/dedup endpoints reject a campaignId the caller doesn't own
- Role: operator B
- Preconditions: Campaign belongs to operator A
- Steps: POST /campaigns/:campaignId/leads/import/apollo, /dedup, /enrich with A's campaignId
- Test data: campaignId=<A's>
- Expected: 404 for all three

**CAMP-008** [P2 / Functional] — [Edge case] Daily send limit caps leads enrolled in one execution pass
- Role: operator
- Preconditions: Campaign.daily_send_limit=5, 20 pre-loaded leads exist
- Steps: Run the campaign to execution
- Test data: 20 leads preloaded
- Expected: Worker caps to 5 leads for this pass

**CAMP-009** [P0 / Functional] — Campaign final status is honest for a partial failure (core to trusting dashboard/billing numbers at all)
- Role: operator
- Preconditions: Mock one step to fail and one to succeed
- Steps: Execute a 2-step campaign where step 2 is forced to throw
- Test data: mocked failure injected
- Expected: Campaign.status='completed_with_errors', not a blanket 'completed'

**CAMP-010** [P0 / Functional] — Retry after a crash does not re-run already-completed steps (prevents double-send/double-charge)
- Role: operator
- Preconditions: CampaignStep A is already status='completed'; re-trigger the worker job
- Steps: n/a
- Test data: n/a
- Expected: Worker skips step A, only processes remaining steps

### Clients

**CLI-001** [P1 / Needs confirmation] — [Needs product confirmation] Admin does NOT get cross-operator visibility on Clients (inconsistent with Campaigns/Approvals which DO give admin that visibility)
- Role: operator A + admin
- Preconditions: Client owned by A
- Steps: GET /clients/:id, PUT /clients/:id as admin using A's client id
- Test data: clientId=<A's>
- Expected: Open question, not a bug by default — needs a product decision on whether this inconsistency is intentional

**CLI-002** [P1 / Functional] — [Data integrity] DELETE /clients/:id cascades correctly
- Role: operator
- Preconditions: Client has campaigns/workflows/tool accounts attached
- Steps: DELETE the client
- Test data: clientId
- Expected: 200; cascaded rows actually gone, not orphaned

### Cross-module

**JOURNEY-001** [P0 / Journey] — Journey 1 — full GTM happy path: client -> tools -> campaign -> approval -> execution -> dashboard
- Role: operator (+admin for approval variant)
- Preconditions: Client created, Smartlead or Brevo connected (mocked provider), LLM stubbed
- Steps: Walk the entire chain end to end
- Test data: n/a
- Expected: Draft -> real CampaignStep rows with a send action present -> submitted -> approved -> ExecutionQueue/CampaignStep reach a terminal, honest status -> dashboard/analytics reflect the real outcome

**JOURNEY-002** [P0 / Journey] — Journey 2 — Deal event -> workflow trigger -> run
- Role: operator
- Preconditions: Workflow configured for deal_created on the same client
- Steps: Create a Deal
- Test data: n/a
- Expected: A real WorkflowRun starts and reaches a terminal status

**JOURNEY-003** [P0 / Journey] — Journey 3 — Campaign send -> email_sent workflow trigger
- Role: operator
- Preconditions: Workflow configured for email_sent, scoped to the campaign's id; Brevo/Smartlead mocked for the send step
- Steps: Execute the campaign through to the send step
- Test data: n/a
- Expected: fireEventTrigger('email_sent') fires the scoped workflow run; an unscoped-to-a-different-campaign workflow does NOT fire

**JOURNEY-004** [P0 / Journey] — Journey 4 — Tool connect -> mock/live execution split
- Role: operator
- Preconditions: A client with no tools connected at all
- Steps: Run a campaign unconnected (mock path), then connect a real-looking (test) API key for the same tool and re-run
- Test data: fake-but-nonempty api key
- Expected: First run: execution.engine.ts's shouldUseMockExecution returns true, mock responses used (e.g. mock_hs_contact_... style ids). Second run: real HTTP call attempted to the provider's base URL (observable via a network stub/interceptor, not a real paid call) — confirms the auto/mock/live switch genuinely keys off whether a real key is present

**JOURNEY-005** [P2 / Needs confirmation] — Journey 5 (dead-end, by design, not bug) — inbox engagement events never reach workflow triggers
- Role: n/a
- Preconditions: none
- Steps: Review: email_opened/clicked/replied/bounced are in trigger-dispatch's allow-list but routes/webhooks.ts never calls fireEventTrigger for any of them
- Test data: n/a
- Expected: Needs product confirmation: acceptable gap for this release, or expected to already work?

### Dashboard/Analytics

**DASH-001** [P1 / Functional/Validation] — [Needs verification] Dashboard numbers match hand-computed expectations from seed/test data
- Role: operator
- Preconditions: Seed a known set of Campaigns/Deals/Executions with known outcomes
- Steps: GET /command-center/metrics and /analytics/summary
- Test data: known seeded counts
- Expected: Returned numbers exactly match manually-computed expected totals

**DASH-002** [P2 / Security/Verification] — DEF-005 (downgraded, confirmed live): GET /api/dashboard/metrics ambiguity is resolved — dead code, not an exploit
- Role: anonymous then operator
- Preconditions: ai-metrics.ts is mounted first (index.ts line 90) and is requireAuth-gated, shadowing dashboard.ts's own unauthenticated /metrics at the same path
- Steps: Call GET /api/dashboard/metrics with no token
- Test data: n/a
- Expected: CONFIRMED live (security-regression.test.js / auth-matrix-results.json): 401, not 200. dashboard.ts's handler is unreachable dead code — recommend deleting the shadowed handler for code hygiene, not a security fix

### Deals

**DEALS-001** [P0 / Functional] — Creating/updating a Deal fires the correct workflow event trigger — core to cross-module Journey 2
- Role: operator
- Preconditions: Workflow listening for deal_created exists for the same client
- Steps: POST /deals
- Test data: deal payload
- Expected: A WorkflowRun starts with triggerSource='deal_created'

**DEALS-002** [P0 / Security/IDOR] — DEF-013 (NEW, High, confirmed live): PUT /deals/:id has NO ownership check at all — any authenticated operator can edit/close any other tenant’s deal
- Role: operator B
- Preconditions: Deal belongs to operator A's client
- Steps: PUT /deals/:id as B
- Test data: dealId=<A's>
- Expected: CONFIRMED live (api-tests, this pass): 200, the deal’s stage actually changes in the DB. Unlike campaigns/workflows/clients, routes/deals.ts does prisma.deal.update({where:{id}}) with zero created_by_operator_id / client ownership filter

**DEALS-003** [P0 / Functional] — Stage changes persist and are reflected in pipeline totals immediately
- Role: operator
- Preconditions: A seeded Deal in stage 'New Lead' with a known amount
- Steps: PUT /deals/:id changing stage to 'Proposal'
- Test data: {"stage":"Proposal"}
- Expected: Deal.stage updates; any pipeline-total/stage-count aggregate (command-center or pipeline view) recomputes to match, not a stale cached number

**DEALS-004** [P1 / Functional/Validation] — Deal amount/value changes are validated (not negative, parses the '$NNK' style string correctly or is migrated to a real numeric type)
- Role: operator
- Preconditions: none
- Steps: PUT /deals/:id with amount='-$5K' or a malformed value
- Test data: amount="-$5K"
- Expected: Expect rejection or sane handling — confirm actual behavior; the schema stores amount as a free-text string per the seed data ('$18.5K'), which is itself worth flagging as a data-integrity design smell for anything doing real arithmetic on it

**DEALS-005** [P2 / Needs confirmation] — Deal ownership transfer (if supported) moves it to the new owner's visibility scope only
- Role: operator A + B
- Preconditions: A deal owned by A
- Steps: Attempt to reassign the deal to B (if such an action exists in the API/UI)
- Test data: n/a
- Expected: Confirm whether reassignment is even a supported action — if yes, verify B can now see/edit it and A's access rules apply correctly after transfer; if no, this is a scope confirmation

**DEALS-006** [P0 / Functional/Validation] — Pipeline totals (sum of deal amounts per stage) match a hand-computed total from seeded data
- Role: operator
- Preconditions: Seed a known set of Deals with known amounts/stages
- Steps: GET whichever endpoint powers the Pipeline board's stage totals
- Test data: known seeded deals
- Expected: Returned per-stage totals exactly match manual arithmetic on the seed data

**DEALS-007** [P2 / Functional/Validation] — health score field accepts and persists its full documented range
- Role: operator
- Preconditions: none
- Steps: POST /deals with health=0 and health=100
- Test data: health=0, health=100
- Expected: Both persist correctly; confirm whether any validation exists for out-of-range values (e.g. health=150)

### Execution/Queue

**EXECQ-001** [P1 / Security] — [Regression guard] POST /execution/trigger is admin-only
- Role: operator
- Preconditions: none
- Steps: Call as a non-admin operator
- Test data: none
- Expected: 403

**EXECQ-002** [P0 / Security] — POST /execution/trigger scopes to the admin's own campaigns only — regression guard for the same previously-real cross-tenant bug as APPR-005
- Role: admin
- Preconditions: Admin has 0 approved campaigns of their own, but other operators have approved campaigns pending execution
- Steps: Call as admin
- Test data: none
- Expected: 0 campaigns queued by this call — does NOT touch other operators' approved campaigns

**EXECQ-003** [P1 / Security] — [Regression guard] Entire /api/queue router is admin-only
- Role: operator
- Preconditions: none
- Steps: Call GET /queue/status, POST /queue/pause, /resume, /clear, /trigger-approved as non-admin
- Test data: none
- Expected: 403 for all six endpoints

**EXECQ-004** [P1 / Blocked] — DO NOT actually call POST /queue/pause or /queue/clear as admin in this environment
- Role: admin
- Preconditions: n/a
- Steps: Mark Blocked — acts on the shared, platform-wide BullMQ queue with no tenant isolation
- Test data: n/a
- Expected: Verify via code review only unless a fully isolated Redis instance is available

**EXECQ-005** [P2 / Functional] — [Low risk] GET /queue/status and GET /execution/status/:campaignId are safe, read-only
- Role: admin/operator
- Preconditions: none
- Steps: Call both as appropriate roles
- Test data: real campaignId
- Expected: 200 with accurate counts/status

### Inbox

**INBOX-001** [P1 / Security/IDOR] — [Regression guard] Unified inbox conversation routes are ownership-scoped via clientId
- Role: operator B
- Preconditions: Conversation belongs to operator A's client
- Steps: GET /clients/:clientId/inbox/conversations as B using A's clientId
- Test data: clientId=<A's>
- Expected: 403/404

**INBOX-002** [P1 / Security] — [Needs verification, ties to DEF-004 severity] What does an unsigned inbox webhook actually write for a REAL clientId?
- Role: anonymous
- Preconditions: none
- Steps: POST a fake payload to /webhooks/inbox/:clientId/:toolId using a REAL, existing clientId
- Test data: clientId=<real>
- Expected: If this creates a real, visible InboxMessage/Conversation row for that tenant, escalate DEF-004's severity for this specific endpoint from HIGH to Critical (fake data injection into a real customer's inbox, not just log-and-discard)

### Leads

**LEADS-001** [P1 / Needs confirmation] — [Needs verification, escalate to P0 if confirmed broken] GET /leads tenant scoping
- Role: operator B
- Preconditions: Leads exist under operator A's client/campaign
- Steps: GET /leads as B (with and without a campaignId/clientId query param pointing at A's data)
- Test data: various
- Expected: Unconfirmed — confirm whether B can see A's leads via query params (potential IDOR) or is correctly scoped

**LEADS-002** [P0 / Functional] — Lead capture via Apollo/Hunter search persists correctly with all fields
- Role: operator
- Preconditions: Client with Apollo or Hunter connected (mocked)
- Steps: POST /campaigns/:campaignId/leads/apollo/search, then inspect Lead rows
- Test data: search criteria
- Expected: Lead rows created with email/name/company/title populated from the (mocked) provider response, linked to the right campaign_id and client_id

**LEADS-003** [P0 / Functional] — CSV/manual import creates Lead rows without requiring a live Apollo search step
- Role: operator
- Preconditions: A campaign with pre-loaded (CSV-style) leads
- Steps: Import a small lead list
- Test data: list of {email, first_name, last_name}
- Expected: Leads persist and are picked up by campaign-worker's usingPreloadedLeads path (confirmed in code: skips live sourcing steps when leads already exist)

**LEADS-004** [P1 / Functional] — Dedup endpoint actually removes/merges duplicate leads within a campaign
- Role: operator
- Preconditions: Two Lead rows with the same email exist under one campaign
- Steps: POST /campaigns/:campaignId/leads/dedup
- Test data: duplicate email
- Expected: Only one Lead row remains for that email, confirm which one survives (e.g. most-enriched) is a deliberate, documented rule not an accident

**LEADS-005** [P1 / Functional] — Enrichment endpoint fills missing fields without clobbering existing good data
- Role: operator
- Preconditions: A Lead with email only (no company/title)
- Steps: POST /campaigns/:campaignId/leads/enrich
- Test data: leadId
- Expected: company/title populated from the (mocked) enrichment provider; fields that already had real data are not overwritten with worse/empty data

**LEADS-006** [P1 / Needs confirmation] — Lead status changes (e.g. contacted/replied/bounced) persist and are queryable
- Role: operator
- Preconditions: A lead that gets enrolled in a campaign send step
- Steps: Run the campaign through to a (mocked) send
- Test data: n/a
- Expected: Lead-level status reflects the outcome of its own enrollment, not just the campaign's aggregate status — confirm this field actually exists and gets written; if it doesn't, that's a gap for the dashboard/analytics numbers to be trustworthy

**LEADS-007** [P2 / Needs confirmation] — No export endpoint exists for Leads
- Role: operator
- Preconditions: none
- Steps: Search routes/leads.ts and the frontend leads page for any CSV/Excel export action
- Test data: n/a
- Expected: Confirm whether export is expected for this release — if yes, it's a gap (routes/leads.ts only has GET /); if no, this is just confirming scope

**LEADS-008** [P2 / Needs confirmation] — Lead assignment to an owner/operator (if the feature exists) is ownership-scoped
- Role: operator
- Preconditions: Check whether Lead has any owner/assigned_to field in the schema
- Steps: Inspect Lead model + any assignment UI
- Test data: n/a
- Expected: Confirm whether assignment is even a real feature in this schema (not seen in the Lead model read in Phase 1) — if it doesn't exist, this is a scope confirmation, not a defect

### Playbooks

**PLAY-001** [P2 / Functional] — GET/POST /playbooks happy path
- Role: operator
- Preconditions: none
- Steps: List playbooks, create one
- Test data: playbook fields
- Expected: 200 list includes the 3 seeded rows; create persists correctly

### Security regression

**AUTH-001** [P1 / Security/Auth] — [Regression guard] GET /api/auth/me with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: auth.ts. Should be rejected before reaching any handler logic
- Steps: Call GET /api/auth/me (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-002** [P1 / Security/Auth] — [Regression guard] GET /api/auth/me with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: auth.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call GET /api/auth/me with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-003** [P1 / Security/Auth] — [Regression guard] PUT /api/auth/profile with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: auth.ts. Should be rejected before reaching any handler logic
- Steps: Call PUT /api/auth/profile (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-004** [P1 / Security/Auth] — [Regression guard] PUT /api/auth/profile with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: auth.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call PUT /api/auth/profile with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-005** [P1 / Security/Auth] — [Regression guard] PUT /api/auth/change-password with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: auth.ts. Should be rejected before reaching any handler logic
- Steps: Call PUT /api/auth/change-password (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-006** [P1 / Security/Auth] — [Regression guard] PUT /api/auth/change-password with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: auth.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call PUT /api/auth/change-password with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-007** [P1 / Security/Auth] — [Regression guard] POST /api/auth/2fa/setup with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: auth.ts. Should be rejected before reaching any handler logic
- Steps: Call POST /api/auth/2fa/setup (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-008** [P1 / Security/Auth] — [Regression guard] POST /api/auth/2fa/setup with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: auth.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call POST /api/auth/2fa/setup with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-009** [P1 / Security/Auth] — [Regression guard] POST /api/auth/2fa/verify with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: auth.ts. Should be rejected before reaching any handler logic
- Steps: Call POST /api/auth/2fa/verify (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-010** [P1 / Security/Auth] — [Regression guard] POST /api/auth/2fa/verify with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: auth.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call POST /api/auth/2fa/verify with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-011** [P0 / Security/Auth] — GET /api/auth/google/callback should require auth — currently has no auth check in source
- Role: None (anonymous)
- Preconditions: Source: auth.ts. Verify whether this exact resolved path is shadowed by an earlier-mounted authenticated router (confirmed true for GET /api/dashboard/metrics — see DEF-005, downgraded to Low/dead-code)
- Steps: Call GET /api/auth/google/callback with no Authorization header
- Test data: n/a
- Expected: 401 expected; CONFIRMED live (Phase 3) that it's actually 200 — this is DEF-001, open and live

**AUTH-012** [P1 / Security/Auth] — [Regression guard] GET /api/auth/sessions with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: auth.ts. Should be rejected before reaching any handler logic
- Steps: Call GET /api/auth/sessions (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-013** [P1 / Security/Auth] — [Regression guard] GET /api/auth/sessions with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: auth.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call GET /api/auth/sessions with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-014** [P1 / Security/Auth] — [Regression guard] POST /api/auth/sessions/:id/revoke with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: auth.ts. Should be rejected before reaching any handler logic
- Steps: Call POST /api/auth/sessions/:id/revoke (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-015** [P1 / Security/Auth] — [Regression guard] POST /api/auth/sessions/:id/revoke with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: auth.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call POST /api/auth/sessions/:id/revoke with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-016** [P2 / Security/IDOR] — [Designed, not yet executed] POST /api/auth/sessions/:id/revoke called with ANOTHER operator's token against operator A's resource id (IDOR check)
- Role: operator (tenant B)
- Preconditions: Source: auth.ts. Two real operators (A, B), each with their own client; A owns the resource under test
- Steps: As operator B, call POST /api/auth/sessions/:id/revoke substituting operator A's real resource id in the path
- Test data: Operator A's real id for the relevant path param
- Expected: 404 (preferred) or 403 expected — NOT yet executed; real fixtures only built for Campaign/Workflow/Client this pass (see 03-manual-checklist.md)

**AUTH-017** [P1 / Security/Auth] — [Regression guard] POST /api/auth/sessions/revoke-all with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: auth.ts. Should be rejected before reaching any handler logic
- Steps: Call POST /api/auth/sessions/revoke-all (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-018** [P1 / Security/Auth] — [Regression guard] POST /api/auth/sessions/revoke-all with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: auth.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call POST /api/auth/sessions/revoke-all with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-019** [P1 / Security/Auth] — [Regression guard] POST /api/auth/logout with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: auth.ts. Should be rejected before reaching any handler logic
- Steps: Call POST /api/auth/logout (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-020** [P1 / Security/Auth] — [Regression guard] POST /api/auth/logout with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: auth.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call POST /api/auth/logout with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-021** [P1 / Security/Auth] — [Regression guard] GET /api/clients with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: clients.ts. Should be rejected before reaching any handler logic
- Steps: Call GET /api/clients (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-022** [P1 / Security/Auth] — [Regression guard] GET /api/clients with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: clients.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call GET /api/clients with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-023** [P1 / Security/Auth] — [Regression guard] POST /api/clients with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: clients.ts. Should be rejected before reaching any handler logic
- Steps: Call POST /api/clients (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-024** [P1 / Security/Auth] — [Regression guard] POST /api/clients with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: clients.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call POST /api/clients with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-025** [P1 / Security/Auth] — [Regression guard] GET /api/clients/:id with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: clients.ts. Should be rejected before reaching any handler logic
- Steps: Call GET /api/clients/:id (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-026** [P1 / Security/Auth] — [Regression guard] GET /api/clients/:id with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: clients.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call GET /api/clients/:id with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-027** [P1 / Security/IDOR] — [Regression guard, executed] GET /api/clients/:id called with ANOTHER operator's token against operator A's resource id (IDOR check)
- Role: operator (tenant B)
- Preconditions: Source: clients.ts. Two real operators (A, B), each with their own client; A owns the resource under test
- Steps: As operator B, call GET /api/clients/:id substituting operator A's real resource id in the path
- Test data: Operator A's real id for the relevant path param
- Expected: 404/403, never operator A's data or a successful write — CONFIRMED passing (api-tests/idor.test.js, Phase 3 live run)

**AUTH-028** [P1 / Security/Auth] — [Regression guard] PUT /api/clients/:id with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: clients.ts. Should be rejected before reaching any handler logic
- Steps: Call PUT /api/clients/:id (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-029** [P1 / Security/Auth] — [Regression guard] PUT /api/clients/:id with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: clients.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call PUT /api/clients/:id with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-030** [P1 / Security/IDOR] — [Regression guard, executed] PUT /api/clients/:id called with ANOTHER operator's token against operator A's resource id (IDOR check)
- Role: operator (tenant B)
- Preconditions: Source: clients.ts. Two real operators (A, B), each with their own client; A owns the resource under test
- Steps: As operator B, call PUT /api/clients/:id substituting operator A's real resource id in the path
- Test data: Operator A's real id for the relevant path param
- Expected: 404/403, never operator A's data or a successful write — CONFIRMED passing (api-tests/idor.test.js, Phase 3 live run)

**AUTH-031** [P1 / Security/Auth] — [Regression guard] DELETE /api/clients/:id with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: clients.ts. Should be rejected before reaching any handler logic
- Steps: Call DELETE /api/clients/:id (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-032** [P1 / Security/Auth] — [Regression guard] DELETE /api/clients/:id with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: clients.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call DELETE /api/clients/:id with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-033** [P1 / Security/IDOR] — [Regression guard, executed] DELETE /api/clients/:id called with ANOTHER operator's token against operator A's resource id (IDOR check)
- Role: operator (tenant B)
- Preconditions: Source: clients.ts. Two real operators (A, B), each with their own client; A owns the resource under test
- Steps: As operator B, call DELETE /api/clients/:id substituting operator A's real resource id in the path
- Test data: Operator A's real id for the relevant path param
- Expected: 404/403, never operator A's data or a successful write — CONFIRMED passing (api-tests/idor.test.js, Phase 3 live run)

**AUTH-034** [P1 / Security/Auth] — [Regression guard] GET /api/clients/:clientId/inbox/conversations with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: unified-inbox.ts. Should be rejected before reaching any handler logic
- Steps: Call GET /api/clients/:clientId/inbox/conversations (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-035** [P1 / Security/Auth] — [Regression guard] GET /api/clients/:clientId/inbox/conversations with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: unified-inbox.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call GET /api/clients/:clientId/inbox/conversations with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-036** [P2 / Security/IDOR] — [Designed, not yet executed] GET /api/clients/:clientId/inbox/conversations called with ANOTHER operator's token against operator A's resource id (IDOR check)
- Role: operator (tenant B)
- Preconditions: Source: unified-inbox.ts. Two real operators (A, B), each with their own client; A owns the resource under test
- Steps: As operator B, call GET /api/clients/:clientId/inbox/conversations substituting operator A's real resource id in the path
- Test data: Operator A's real id for the relevant path param
- Expected: 404 (preferred) or 403 expected — NOT yet executed; real fixtures only built for Campaign/Workflow/Client this pass (see 03-manual-checklist.md)

**AUTH-037** [P1 / Security/Auth] — [Regression guard] GET /api/clients/:clientId/inbox/conversations/:conversationId/messages with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: unified-inbox.ts. Should be rejected before reaching any handler logic
- Steps: Call GET /api/clients/:clientId/inbox/conversations/:conversationId/messages (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-038** [P1 / Security/Auth] — [Regression guard] GET /api/clients/:clientId/inbox/conversations/:conversationId/messages with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: unified-inbox.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call GET /api/clients/:clientId/inbox/conversations/:conversationId/messages with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-039** [P2 / Security/IDOR] — [Designed, not yet executed] GET /api/clients/:clientId/inbox/conversations/:conversationId/messages called with ANOTHER operator's token against operator A's resource id (IDOR check)
- Role: operator (tenant B)
- Preconditions: Source: unified-inbox.ts. Two real operators (A, B), each with their own client; A owns the resource under test
- Steps: As operator B, call GET /api/clients/:clientId/inbox/conversations/:conversationId/messages substituting operator A's real resource id in the path
- Test data: Operator A's real id for the relevant path param
- Expected: 404 (preferred) or 403 expected — NOT yet executed; real fixtures only built for Campaign/Workflow/Client this pass (see 03-manual-checklist.md)

**AUTH-040** [P1 / Security/Auth] — [Regression guard] POST /api/clients/:clientId/inbox/conversations/:conversationId/send with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: unified-inbox.ts. Should be rejected before reaching any handler logic
- Steps: Call POST /api/clients/:clientId/inbox/conversations/:conversationId/send (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-041** [P1 / Security/Auth] — [Regression guard] POST /api/clients/:clientId/inbox/conversations/:conversationId/send with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: unified-inbox.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call POST /api/clients/:clientId/inbox/conversations/:conversationId/send with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-042** [P2 / Security/IDOR] — [Designed, not yet executed] POST /api/clients/:clientId/inbox/conversations/:conversationId/send called with ANOTHER operator's token against operator A's resource id (IDOR check)
- Role: operator (tenant B)
- Preconditions: Source: unified-inbox.ts. Two real operators (A, B), each with their own client; A owns the resource under test
- Steps: As operator B, call POST /api/clients/:clientId/inbox/conversations/:conversationId/send substituting operator A's real resource id in the path
- Test data: Operator A's real id for the relevant path param
- Expected: 404 (preferred) or 403 expected — NOT yet executed; real fixtures only built for Campaign/Workflow/Client this pass (see 03-manual-checklist.md)

**AUTH-043** [P1 / Security/Auth] — [Regression guard] POST /api/clients/:clientId/inbox/sync with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: unified-inbox.ts. Should be rejected before reaching any handler logic
- Steps: Call POST /api/clients/:clientId/inbox/sync (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-044** [P1 / Security/Auth] — [Regression guard] POST /api/clients/:clientId/inbox/sync with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: unified-inbox.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call POST /api/clients/:clientId/inbox/sync with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-045** [P2 / Security/IDOR] — [Designed, not yet executed] POST /api/clients/:clientId/inbox/sync called with ANOTHER operator's token against operator A's resource id (IDOR check)
- Role: operator (tenant B)
- Preconditions: Source: unified-inbox.ts. Two real operators (A, B), each with their own client; A owns the resource under test
- Steps: As operator B, call POST /api/clients/:clientId/inbox/sync substituting operator A's real resource id in the path
- Test data: Operator A's real id for the relevant path param
- Expected: 404 (preferred) or 403 expected — NOT yet executed; real fixtures only built for Campaign/Workflow/Client this pass (see 03-manual-checklist.md)

**AUTH-046** [P1 / Security/Auth] — [Regression guard] PATCH /api/clients/:clientId/inbox/conversations/:conversationId/status with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: unified-inbox.ts. Should be rejected before reaching any handler logic
- Steps: Call PATCH /api/clients/:clientId/inbox/conversations/:conversationId/status (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-047** [P1 / Security/Auth] — [Regression guard] PATCH /api/clients/:clientId/inbox/conversations/:conversationId/status with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: unified-inbox.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call PATCH /api/clients/:clientId/inbox/conversations/:conversationId/status with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-048** [P2 / Security/IDOR] — [Designed, not yet executed] PATCH /api/clients/:clientId/inbox/conversations/:conversationId/status called with ANOTHER operator's token against operator A's resource id (IDOR check)
- Role: operator (tenant B)
- Preconditions: Source: unified-inbox.ts. Two real operators (A, B), each with their own client; A owns the resource under test
- Steps: As operator B, call PATCH /api/clients/:clientId/inbox/conversations/:conversationId/status substituting operator A's real resource id in the path
- Test data: Operator A's real id for the relevant path param
- Expected: 404 (preferred) or 403 expected — NOT yet executed; real fixtures only built for Campaign/Workflow/Client this pass (see 03-manual-checklist.md)

**AUTH-049** [P2 / Security/Auth] — GET /api/tools is public by design — confirm it works with NO token and returns only non-sensitive catalog data
- Role: None (anonymous)
- Preconditions: Source: tools.ts. Server running, no Authorization header sent
- Steps: Call GET /api/tools with no Authorization header
- Test data: n/a
- Expected: 200, body contains only public catalog/plan data, no per-client or per-operator fields. CONFIRMED (Phase 3 live run).

**AUTH-050** [P1 / Security/Auth] — [Regression guard] GET /api/tools/apollo/status with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: tools.ts. Should be rejected before reaching any handler logic
- Steps: Call GET /api/tools/apollo/status (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-051** [P1 / Security/Auth] — [Regression guard] GET /api/tools/apollo/status with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: tools.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call GET /api/tools/apollo/status with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-052** [P1 / Security/Auth] — [Regression guard] GET /api/tools/apollo/mailboxes with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: tools.ts. Should be rejected before reaching any handler logic
- Steps: Call GET /api/tools/apollo/mailboxes (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-053** [P1 / Security/Auth] — [Regression guard] GET /api/tools/apollo/mailboxes with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: tools.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call GET /api/tools/apollo/mailboxes with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-054** [P1 / Security/Auth] — [Regression guard] GET /api/tools/smartlead/mailboxes with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: tools.ts. Should be rejected before reaching any handler logic
- Steps: Call GET /api/tools/smartlead/mailboxes (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-055** [P1 / Security/Auth] — [Regression guard] GET /api/tools/smartlead/mailboxes with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: tools.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call GET /api/tools/smartlead/mailboxes with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-056** [P1 / Security/Auth] — [Regression guard] GET /api/tools/accounts/:clientId with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: tools.ts. Should be rejected before reaching any handler logic
- Steps: Call GET /api/tools/accounts/:clientId (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-057** [P1 / Security/Auth] — [Regression guard] GET /api/tools/accounts/:clientId with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: tools.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call GET /api/tools/accounts/:clientId with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-058** [P2 / Security/IDOR] — [Designed, not yet executed] GET /api/tools/accounts/:clientId called with ANOTHER operator's token against operator A's resource id (IDOR check)
- Role: operator (tenant B)
- Preconditions: Source: tools.ts. Two real operators (A, B), each with their own client; A owns the resource under test
- Steps: As operator B, call GET /api/tools/accounts/:clientId substituting operator A's real resource id in the path
- Test data: Operator A's real id for the relevant path param
- Expected: 404 (preferred) or 403 expected — NOT yet executed; real fixtures only built for Campaign/Workflow/Client this pass (see 03-manual-checklist.md)

**AUTH-059** [P1 / Security/Auth] — [Regression guard] POST /api/tools/accounts with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: tools.ts. Should be rejected before reaching any handler logic
- Steps: Call POST /api/tools/accounts (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-060** [P1 / Security/Auth] — [Regression guard] POST /api/tools/accounts with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: tools.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call POST /api/tools/accounts with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-061** [P1 / Security/Auth] — [Regression guard] POST /api/tools/accounts/:id/test with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: tools.ts. Should be rejected before reaching any handler logic
- Steps: Call POST /api/tools/accounts/:id/test (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-062** [P1 / Security/Auth] — [Regression guard] POST /api/tools/accounts/:id/test with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: tools.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call POST /api/tools/accounts/:id/test with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-063** [P2 / Security/IDOR] — [Designed, not yet executed] POST /api/tools/accounts/:id/test called with ANOTHER operator's token against operator A's resource id (IDOR check)
- Role: operator (tenant B)
- Preconditions: Source: tools.ts. Two real operators (A, B), each with their own client; A owns the resource under test
- Steps: As operator B, call POST /api/tools/accounts/:id/test substituting operator A's real resource id in the path
- Test data: Operator A's real id for the relevant path param
- Expected: 404 (preferred) or 403 expected — NOT yet executed; real fixtures only built for Campaign/Workflow/Client this pass (see 03-manual-checklist.md)

**AUTH-064** [P1 / Security/Auth] — [Regression guard] PATCH /api/tools/accounts/:id/config with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: tools.ts. Should be rejected before reaching any handler logic
- Steps: Call PATCH /api/tools/accounts/:id/config (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-065** [P1 / Security/Auth] — [Regression guard] PATCH /api/tools/accounts/:id/config with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: tools.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call PATCH /api/tools/accounts/:id/config with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-066** [P2 / Security/IDOR] — [Designed, not yet executed] PATCH /api/tools/accounts/:id/config called with ANOTHER operator's token against operator A's resource id (IDOR check)
- Role: operator (tenant B)
- Preconditions: Source: tools.ts. Two real operators (A, B), each with their own client; A owns the resource under test
- Steps: As operator B, call PATCH /api/tools/accounts/:id/config substituting operator A's real resource id in the path
- Test data: Operator A's real id for the relevant path param
- Expected: 404 (preferred) or 403 expected — NOT yet executed; real fixtures only built for Campaign/Workflow/Client this pass (see 03-manual-checklist.md)

**AUTH-067** [P1 / Security/Auth] — [Regression guard] DELETE /api/tools/accounts/:id with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: tools.ts. Should be rejected before reaching any handler logic
- Steps: Call DELETE /api/tools/accounts/:id (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-068** [P1 / Security/Auth] — [Regression guard] DELETE /api/tools/accounts/:id with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: tools.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call DELETE /api/tools/accounts/:id with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-069** [P2 / Security/IDOR] — [Designed, not yet executed] DELETE /api/tools/accounts/:id called with ANOTHER operator's token against operator A's resource id (IDOR check)
- Role: operator (tenant B)
- Preconditions: Source: tools.ts. Two real operators (A, B), each with their own client; A owns the resource under test
- Steps: As operator B, call DELETE /api/tools/accounts/:id substituting operator A's real resource id in the path
- Test data: Operator A's real id for the relevant path param
- Expected: 404 (preferred) or 403 expected — NOT yet executed; real fixtures only built for Campaign/Workflow/Client this pass (see 03-manual-checklist.md)

**AUTH-070** [P1 / Security/Auth] — [Regression guard] GET /api/executions with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: executions.ts. Should be rejected before reaching any handler logic
- Steps: Call GET /api/executions (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-071** [P1 / Security/Auth] — [Regression guard] GET /api/executions with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: executions.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call GET /api/executions with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-072** [P1 / Security/Auth] — [Regression guard] POST /api/executions with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: executions.ts. Should be rejected before reaching any handler logic
- Steps: Call POST /api/executions (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-073** [P1 / Security/Auth] — [Regression guard] POST /api/executions with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: executions.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call POST /api/executions with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-074** [P2 / Security/Auth] — GET /api/plans is public by design — confirm it works with NO token and returns only non-sensitive catalog data
- Role: None (anonymous)
- Preconditions: Source: plans.ts. Server running, no Authorization header sent
- Steps: Call GET /api/plans with no Authorization header
- Test data: n/a
- Expected: 200, body contains only public catalog/plan data, no per-client or per-operator fields. CONFIRMED (Phase 3 live run).

**AUTH-075** [P1 / Security/Auth] — [Regression guard] POST /api/campaigns/send-test with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: campaigns.ts. Should be rejected before reaching any handler logic
- Steps: Call POST /api/campaigns/send-test (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-076** [P1 / Security/Auth] — [Regression guard] POST /api/campaigns/send-test with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: campaigns.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call POST /api/campaigns/send-test with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-077** [P1 / Security/Auth] — [Regression guard] POST /api/campaigns/plan with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: campaigns.ts. Should be rejected before reaching any handler logic
- Steps: Call POST /api/campaigns/plan (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-078** [P1 / Security/Auth] — [Regression guard] POST /api/campaigns/plan with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: campaigns.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call POST /api/campaigns/plan with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-079** [P1 / Security/Auth] — [Regression guard] GET /api/campaigns with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: campaigns.ts. Should be rejected before reaching any handler logic
- Steps: Call GET /api/campaigns (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-080** [P1 / Security/Auth] — [Regression guard] GET /api/campaigns with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: campaigns.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call GET /api/campaigns with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-081** [P1 / Security/Auth] — [Regression guard] GET /api/campaigns/:id with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: campaigns.ts. Should be rejected before reaching any handler logic
- Steps: Call GET /api/campaigns/:id (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-082** [P1 / Security/Auth] — [Regression guard] GET /api/campaigns/:id with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: campaigns.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call GET /api/campaigns/:id with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-083** [P1 / Security/IDOR] — [Regression guard, executed] GET /api/campaigns/:id called with ANOTHER operator's token against operator A's resource id (IDOR check)
- Role: operator (tenant B)
- Preconditions: Source: campaigns.ts. Two real operators (A, B), each with their own client; A owns the resource under test
- Steps: As operator B, call GET /api/campaigns/:id substituting operator A's real resource id in the path
- Test data: Operator A's real id for the relevant path param
- Expected: 404/403, never operator A's data or a successful write — CONFIRMED passing (api-tests/idor.test.js, Phase 3 live run)

**AUTH-084** [P1 / Security/Auth] — [Regression guard] DELETE /api/campaigns/:id with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: campaigns.ts. Should be rejected before reaching any handler logic
- Steps: Call DELETE /api/campaigns/:id (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-085** [P1 / Security/Auth] — [Regression guard] DELETE /api/campaigns/:id with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: campaigns.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call DELETE /api/campaigns/:id with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-086** [P1 / Security/IDOR] — [Regression guard, executed] DELETE /api/campaigns/:id called with ANOTHER operator's token against operator A's resource id (IDOR check)
- Role: operator (tenant B)
- Preconditions: Source: campaigns.ts. Two real operators (A, B), each with their own client; A owns the resource under test
- Steps: As operator B, call DELETE /api/campaigns/:id substituting operator A's real resource id in the path
- Test data: Operator A's real id for the relevant path param
- Expected: 404/403, never operator A's data or a successful write — CONFIRMED passing (api-tests/idor.test.js, Phase 3 live run)

**AUTH-087** [P1 / Security/Auth] — [Regression guard] POST /api/campaigns/draft with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: campaigns.ts. Should be rejected before reaching any handler logic
- Steps: Call POST /api/campaigns/draft (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-088** [P1 / Security/Auth] — [Regression guard] POST /api/campaigns/draft with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: campaigns.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call POST /api/campaigns/draft with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-089** [P1 / Security/Auth] — [Regression guard] PATCH /api/campaigns/:id/draft with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: campaigns.ts. Should be rejected before reaching any handler logic
- Steps: Call PATCH /api/campaigns/:id/draft (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-090** [P1 / Security/Auth] — [Regression guard] PATCH /api/campaigns/:id/draft with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: campaigns.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call PATCH /api/campaigns/:id/draft with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-091** [P2 / Security/IDOR] — [Designed, not yet executed] PATCH /api/campaigns/:id/draft called with ANOTHER operator's token against operator A's resource id (IDOR check)
- Role: operator (tenant B)
- Preconditions: Source: campaigns.ts. Two real operators (A, B), each with their own client; A owns the resource under test
- Steps: As operator B, call PATCH /api/campaigns/:id/draft substituting operator A's real resource id in the path
- Test data: Operator A's real id for the relevant path param
- Expected: 404 (preferred) or 403 expected — NOT yet executed; real fixtures only built for Campaign/Workflow/Client this pass (see 03-manual-checklist.md)

**AUTH-092** [P1 / Security/Auth] — [Regression guard] POST /api/campaigns/:campaignId/leads/import/apollo with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: campaigns.ts. Should be rejected before reaching any handler logic
- Steps: Call POST /api/campaigns/:campaignId/leads/import/apollo (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-093** [P1 / Security/Auth] — [Regression guard] POST /api/campaigns/:campaignId/leads/import/apollo with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: campaigns.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call POST /api/campaigns/:campaignId/leads/import/apollo with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-094** [P2 / Security/IDOR] — [Designed, not yet executed] POST /api/campaigns/:campaignId/leads/import/apollo called with ANOTHER operator's token against operator A's resource id (IDOR check)
- Role: operator (tenant B)
- Preconditions: Source: campaigns.ts. Two real operators (A, B), each with their own client; A owns the resource under test
- Steps: As operator B, call POST /api/campaigns/:campaignId/leads/import/apollo substituting operator A's real resource id in the path
- Test data: Operator A's real id for the relevant path param
- Expected: 404 (preferred) or 403 expected — NOT yet executed; real fixtures only built for Campaign/Workflow/Client this pass (see 03-manual-checklist.md)

**AUTH-095** [P1 / Security/Auth] — [Regression guard] POST /api/campaigns/:campaignId/leads/apollo/search with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: campaigns.ts. Should be rejected before reaching any handler logic
- Steps: Call POST /api/campaigns/:campaignId/leads/apollo/search (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-096** [P1 / Security/Auth] — [Regression guard] POST /api/campaigns/:campaignId/leads/apollo/search with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: campaigns.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call POST /api/campaigns/:campaignId/leads/apollo/search with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-097** [P2 / Security/IDOR] — [Designed, not yet executed] POST /api/campaigns/:campaignId/leads/apollo/search called with ANOTHER operator's token against operator A's resource id (IDOR check)
- Role: operator (tenant B)
- Preconditions: Source: campaigns.ts. Two real operators (A, B), each with their own client; A owns the resource under test
- Steps: As operator B, call POST /api/campaigns/:campaignId/leads/apollo/search substituting operator A's real resource id in the path
- Test data: Operator A's real id for the relevant path param
- Expected: 404 (preferred) or 403 expected — NOT yet executed; real fixtures only built for Campaign/Workflow/Client this pass (see 03-manual-checklist.md)

**AUTH-098** [P1 / Security/Auth] — [Regression guard] POST /api/campaigns/:campaignId/leads/dedup with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: campaigns.ts. Should be rejected before reaching any handler logic
- Steps: Call POST /api/campaigns/:campaignId/leads/dedup (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-099** [P1 / Security/Auth] — [Regression guard] POST /api/campaigns/:campaignId/leads/dedup with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: campaigns.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call POST /api/campaigns/:campaignId/leads/dedup with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-100** [P2 / Security/IDOR] — [Designed, not yet executed] POST /api/campaigns/:campaignId/leads/dedup called with ANOTHER operator's token against operator A's resource id (IDOR check)
- Role: operator (tenant B)
- Preconditions: Source: campaigns.ts. Two real operators (A, B), each with their own client; A owns the resource under test
- Steps: As operator B, call POST /api/campaigns/:campaignId/leads/dedup substituting operator A's real resource id in the path
- Test data: Operator A's real id for the relevant path param
- Expected: 404 (preferred) or 403 expected — NOT yet executed; real fixtures only built for Campaign/Workflow/Client this pass (see 03-manual-checklist.md)

**AUTH-101** [P1 / Security/Auth] — [Regression guard] POST /api/campaigns/:campaignId/leads/enrich with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: campaigns.ts. Should be rejected before reaching any handler logic
- Steps: Call POST /api/campaigns/:campaignId/leads/enrich (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-102** [P1 / Security/Auth] — [Regression guard] POST /api/campaigns/:campaignId/leads/enrich with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: campaigns.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call POST /api/campaigns/:campaignId/leads/enrich with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-103** [P2 / Security/IDOR] — [Designed, not yet executed] POST /api/campaigns/:campaignId/leads/enrich called with ANOTHER operator's token against operator A's resource id (IDOR check)
- Role: operator (tenant B)
- Preconditions: Source: campaigns.ts. Two real operators (A, B), each with their own client; A owns the resource under test
- Steps: As operator B, call POST /api/campaigns/:campaignId/leads/enrich substituting operator A's real resource id in the path
- Test data: Operator A's real id for the relevant path param
- Expected: 404 (preferred) or 403 expected — NOT yet executed; real fixtures only built for Campaign/Workflow/Client this pass (see 03-manual-checklist.md)

**AUTH-104** [P0 / Security/Auth] — POST /api/nodes/test-nodes should require auth — currently has no auth check in source
- Role: None (anonymous)
- Preconditions: Source: node-status.ts. Verify whether this exact resolved path is shadowed by an earlier-mounted authenticated router (confirmed true for GET /api/dashboard/metrics — see DEF-005, downgraded to Low/dead-code)
- Steps: Call POST /api/nodes/test-nodes with no Authorization header
- Test data: n/a
- Expected: 401 expected; CONFIRMED live (Phase 3) that it's actually 200 — this is DEF-001, open and live

**AUTH-105** [P1 / Security/Auth] — [Regression guard] POST /api/approvals/submit with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: approvals.ts. Should be rejected before reaching any handler logic
- Steps: Call POST /api/approvals/submit (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-106** [P1 / Security/Auth] — [Regression guard] POST /api/approvals/submit with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: approvals.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call POST /api/approvals/submit with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-107** [P1 / Security/Auth] — [Regression guard] POST /api/approvals/review with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: approvals.ts. Should be rejected before reaching any handler logic
- Steps: Call POST /api/approvals/review (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-108** [P1 / Security/Auth] — [Regression guard] POST /api/approvals/review with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: approvals.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call POST /api/approvals/review with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-109** [P1 / Security/Auth] — [Regression guard] GET /api/approvals/pending with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: approvals.ts. Should be rejected before reaching any handler logic
- Steps: Call GET /api/approvals/pending (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-110** [P1 / Security/Auth] — [Regression guard] GET /api/approvals/pending with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: approvals.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call GET /api/approvals/pending with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-111** [P1 / Security/Auth] — [Regression guard] GET /api/approvals/history/:campaignId with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: approvals.ts. Should be rejected before reaching any handler logic
- Steps: Call GET /api/approvals/history/:campaignId (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-112** [P1 / Security/Auth] — [Regression guard] GET /api/approvals/history/:campaignId with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: approvals.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call GET /api/approvals/history/:campaignId with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-113** [P2 / Security/IDOR] — [Designed, not yet executed] GET /api/approvals/history/:campaignId called with ANOTHER operator's token against operator A's resource id (IDOR check)
- Role: operator (tenant B)
- Preconditions: Source: approvals.ts. Two real operators (A, B), each with their own client; A owns the resource under test
- Steps: As operator B, call GET /api/approvals/history/:campaignId substituting operator A's real resource id in the path
- Test data: Operator A's real id for the relevant path param
- Expected: 404 (preferred) or 403 expected — NOT yet executed; real fixtures only built for Campaign/Workflow/Client this pass (see 03-manual-checklist.md)

**AUTH-114** [P1 / Security/Auth] — [Regression guard] POST /api/execution/trigger with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: execution.ts. Should be rejected before reaching any handler logic
- Steps: Call POST /api/execution/trigger (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-115** [P1 / Security/Auth] — [Regression guard] POST /api/execution/trigger with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: execution.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call POST /api/execution/trigger with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-116** [P1 / Security/Auth] — [Regression guard] POST /api/execution/trigger called by a non-admin operator token
- Role: operator
- Preconditions: Source: execution.ts. Real operator-role test user
- Steps: Call POST /api/execution/trigger with a valid operator (non-admin) token
- Test data: n/a
- Expected: 403 Forbidden. CONFIRMED passing (Phase 3 live run).

**AUTH-117** [P1 / Security/Auth] — [Regression guard] GET /api/execution/status/:campaignId with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: execution.ts. Should be rejected before reaching any handler logic
- Steps: Call GET /api/execution/status/:campaignId (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-118** [P1 / Security/Auth] — [Regression guard] GET /api/execution/status/:campaignId with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: execution.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call GET /api/execution/status/:campaignId with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-119** [P2 / Security/IDOR] — [Designed, not yet executed] GET /api/execution/status/:campaignId called with ANOTHER operator's token against operator A's resource id (IDOR check)
- Role: operator (tenant B)
- Preconditions: Source: execution.ts. Two real operators (A, B), each with their own client; A owns the resource under test
- Steps: As operator B, call GET /api/execution/status/:campaignId substituting operator A's real resource id in the path
- Test data: Operator A's real id for the relevant path param
- Expected: 404 (preferred) or 403 expected — NOT yet executed; real fixtures only built for Campaign/Workflow/Client this pass (see 03-manual-checklist.md)

**AUTH-120** [P1 / Security/Auth] — [Regression guard] GET /api/queue/status with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: queue.ts. Should be rejected before reaching any handler logic
- Steps: Call GET /api/queue/status (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-121** [P1 / Security/Auth] — [Regression guard] GET /api/queue/status with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: queue.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call GET /api/queue/status with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-122** [P1 / Security/Auth] — [Regression guard] GET /api/queue/status called by a non-admin operator token
- Role: operator
- Preconditions: Source: queue.ts. Real operator-role test user
- Steps: Call GET /api/queue/status with a valid operator (non-admin) token
- Test data: n/a
- Expected: 403 Forbidden. CONFIRMED passing (Phase 3 live run).

**AUTH-123** [P1 / Security/Auth] — [Regression guard] GET /api/queue/jobs/:jobId with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: queue.ts. Should be rejected before reaching any handler logic
- Steps: Call GET /api/queue/jobs/:jobId (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-124** [P1 / Security/Auth] — [Regression guard] GET /api/queue/jobs/:jobId with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: queue.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call GET /api/queue/jobs/:jobId with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-125** [P1 / Security/Auth] — [Regression guard] GET /api/queue/jobs/:jobId called by a non-admin operator token
- Role: operator
- Preconditions: Source: queue.ts. Real operator-role test user
- Steps: Call GET /api/queue/jobs/:jobId with a valid operator (non-admin) token
- Test data: n/a
- Expected: 403 Forbidden. CONFIRMED passing (Phase 3 live run).

**AUTH-126** [P2 / Security/IDOR] — [Designed, not yet executed] GET /api/queue/jobs/:jobId called with ANOTHER operator's token against operator A's resource id (IDOR check)
- Role: operator (tenant B)
- Preconditions: Source: queue.ts. Two real operators (A, B), each with their own client; A owns the resource under test
- Steps: As operator B, call GET /api/queue/jobs/:jobId substituting operator A's real resource id in the path
- Test data: Operator A's real id for the relevant path param
- Expected: 404 (preferred) or 403 expected — NOT yet executed; real fixtures only built for Campaign/Workflow/Client this pass (see 03-manual-checklist.md)

**AUTH-127** [P1 / Security/Auth] — [Regression guard] POST /api/queue/pause with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: queue.ts. Should be rejected before reaching any handler logic
- Steps: Call POST /api/queue/pause (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-128** [P1 / Security/Auth] — [Regression guard] POST /api/queue/pause with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: queue.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call POST /api/queue/pause with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-129** [P1 / Security/Auth] — [Regression guard] POST /api/queue/pause called by a non-admin operator token
- Role: operator
- Preconditions: Source: queue.ts. Real operator-role test user
- Steps: Call POST /api/queue/pause with a valid operator (non-admin) token
- Test data: n/a
- Expected: 403 Forbidden. CONFIRMED passing (Phase 3 live run).

**AUTH-130** [P1 / Security/Auth] — [Regression guard] POST /api/queue/resume with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: queue.ts. Should be rejected before reaching any handler logic
- Steps: Call POST /api/queue/resume (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-131** [P1 / Security/Auth] — [Regression guard] POST /api/queue/resume with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: queue.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call POST /api/queue/resume with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-132** [P1 / Security/Auth] — [Regression guard] POST /api/queue/resume called by a non-admin operator token
- Role: operator
- Preconditions: Source: queue.ts. Real operator-role test user
- Steps: Call POST /api/queue/resume with a valid operator (non-admin) token
- Test data: n/a
- Expected: 403 Forbidden. CONFIRMED passing (Phase 3 live run).

**AUTH-133** [P1 / Security/Auth] — [Regression guard] POST /api/queue/clear with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: queue.ts. Should be rejected before reaching any handler logic
- Steps: Call POST /api/queue/clear (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-134** [P1 / Security/Auth] — [Regression guard] POST /api/queue/clear with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: queue.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call POST /api/queue/clear with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-135** [P1 / Security/Auth] — [Regression guard] POST /api/queue/clear called by a non-admin operator token
- Role: operator
- Preconditions: Source: queue.ts. Real operator-role test user
- Steps: Call POST /api/queue/clear with a valid operator (non-admin) token
- Test data: n/a
- Expected: 403 Forbidden. CONFIRMED passing (Phase 3 live run).

**AUTH-136** [P1 / Security/Auth] — [Regression guard] POST /api/queue/trigger-approved with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: queue.ts. Should be rejected before reaching any handler logic
- Steps: Call POST /api/queue/trigger-approved (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-137** [P1 / Security/Auth] — [Regression guard] POST /api/queue/trigger-approved with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: queue.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call POST /api/queue/trigger-approved with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-138** [P1 / Security/Auth] — [Regression guard] POST /api/queue/trigger-approved called by a non-admin operator token
- Role: operator
- Preconditions: Source: queue.ts. Real operator-role test user
- Steps: Call POST /api/queue/trigger-approved with a valid operator (non-admin) token
- Test data: n/a
- Expected: 403 Forbidden. CONFIRMED passing (Phase 3 live run).

**AUTH-139** [P1 / Security/Auth] — [Regression guard] GET /api/workflows with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: workflows.ts. Should be rejected before reaching any handler logic
- Steps: Call GET /api/workflows (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-140** [P1 / Security/Auth] — [Regression guard] GET /api/workflows with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: workflows.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call GET /api/workflows with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-141** [P1 / Security/Auth] — [Regression guard] POST /api/workflows with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: workflows.ts. Should be rejected before reaching any handler logic
- Steps: Call POST /api/workflows (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-142** [P1 / Security/Auth] — [Regression guard] POST /api/workflows with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: workflows.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call POST /api/workflows with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-143** [P1 / Security/Auth] — [Regression guard] GET /api/workflows/:id with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: workflows.ts. Should be rejected before reaching any handler logic
- Steps: Call GET /api/workflows/:id (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-144** [P1 / Security/Auth] — [Regression guard] GET /api/workflows/:id with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: workflows.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call GET /api/workflows/:id with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-145** [P1 / Security/IDOR] — [Regression guard, executed] GET /api/workflows/:id called with ANOTHER operator's token against operator A's resource id (IDOR check)
- Role: operator (tenant B)
- Preconditions: Source: workflows.ts. Two real operators (A, B), each with their own client; A owns the resource under test
- Steps: As operator B, call GET /api/workflows/:id substituting operator A's real resource id in the path
- Test data: Operator A's real id for the relevant path param
- Expected: 404/403, never operator A's data or a successful write — CONFIRMED passing (api-tests/idor.test.js, Phase 3 live run)

**AUTH-146** [P1 / Security/Auth] — [Regression guard] PUT /api/workflows/:id with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: workflows.ts. Should be rejected before reaching any handler logic
- Steps: Call PUT /api/workflows/:id (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-147** [P1 / Security/Auth] — [Regression guard] PUT /api/workflows/:id with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: workflows.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call PUT /api/workflows/:id with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-148** [P1 / Security/IDOR] — [Regression guard, executed] PUT /api/workflows/:id called with ANOTHER operator's token against operator A's resource id (IDOR check)
- Role: operator (tenant B)
- Preconditions: Source: workflows.ts. Two real operators (A, B), each with their own client; A owns the resource under test
- Steps: As operator B, call PUT /api/workflows/:id substituting operator A's real resource id in the path
- Test data: Operator A's real id for the relevant path param
- Expected: 404/403, never operator A's data or a successful write — CONFIRMED passing (api-tests/idor.test.js, Phase 3 live run)

**AUTH-149** [P1 / Security/Auth] — [Regression guard] POST /api/workflows/test-webhook with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: workflows.ts. Should be rejected before reaching any handler logic
- Steps: Call POST /api/workflows/test-webhook (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-150** [P1 / Security/Auth] — [Regression guard] POST /api/workflows/test-webhook with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: workflows.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call POST /api/workflows/test-webhook with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-151** [P1 / Security/Auth] — [Regression guard] GET /api/workflows/:id/runs with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: workflows.ts. Should be rejected before reaching any handler logic
- Steps: Call GET /api/workflows/:id/runs (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-152** [P1 / Security/Auth] — [Regression guard] GET /api/workflows/:id/runs with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: workflows.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call GET /api/workflows/:id/runs with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-153** [P2 / Security/IDOR] — [Designed, not yet executed] GET /api/workflows/:id/runs called with ANOTHER operator's token against operator A's resource id (IDOR check)
- Role: operator (tenant B)
- Preconditions: Source: workflows.ts. Two real operators (A, B), each with their own client; A owns the resource under test
- Steps: As operator B, call GET /api/workflows/:id/runs substituting operator A's real resource id in the path
- Test data: Operator A's real id for the relevant path param
- Expected: 404 (preferred) or 403 expected — NOT yet executed; real fixtures only built for Campaign/Workflow/Client this pass (see 03-manual-checklist.md)

**AUTH-154** [P1 / Security/Auth] — [Regression guard] POST /api/workflows/:id/runs with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: workflows.ts. Should be rejected before reaching any handler logic
- Steps: Call POST /api/workflows/:id/runs (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-155** [P1 / Security/Auth] — [Regression guard] POST /api/workflows/:id/runs with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: workflows.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call POST /api/workflows/:id/runs with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-156** [P2 / Security/IDOR] — [Designed, not yet executed] POST /api/workflows/:id/runs called with ANOTHER operator's token against operator A's resource id (IDOR check)
- Role: operator (tenant B)
- Preconditions: Source: workflows.ts. Two real operators (A, B), each with their own client; A owns the resource under test
- Steps: As operator B, call POST /api/workflows/:id/runs substituting operator A's real resource id in the path
- Test data: Operator A's real id for the relevant path param
- Expected: 404 (preferred) or 403 expected — NOT yet executed; real fixtures only built for Campaign/Workflow/Client this pass (see 03-manual-checklist.md)

**AUTH-157** [P1 / Security/Auth] — [Regression guard] POST /api/workflows/:id/test with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: workflows.ts. Should be rejected before reaching any handler logic
- Steps: Call POST /api/workflows/:id/test (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-158** [P1 / Security/Auth] — [Regression guard] POST /api/workflows/:id/test with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: workflows.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call POST /api/workflows/:id/test with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-159** [P2 / Security/IDOR] — [Designed, not yet executed] POST /api/workflows/:id/test called with ANOTHER operator's token against operator A's resource id (IDOR check)
- Role: operator (tenant B)
- Preconditions: Source: workflows.ts. Two real operators (A, B), each with their own client; A owns the resource under test
- Steps: As operator B, call POST /api/workflows/:id/test substituting operator A's real resource id in the path
- Test data: Operator A's real id for the relevant path param
- Expected: 404 (preferred) or 403 expected — NOT yet executed; real fixtures only built for Campaign/Workflow/Client this pass (see 03-manual-checklist.md)

**AUTH-160** [P1 / Security/Auth] — [Regression guard] DELETE /api/workflows/:id with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: workflows.ts. Should be rejected before reaching any handler logic
- Steps: Call DELETE /api/workflows/:id (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-161** [P1 / Security/Auth] — [Regression guard] DELETE /api/workflows/:id with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: workflows.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call DELETE /api/workflows/:id with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-162** [P1 / Security/IDOR] — [Regression guard, executed] DELETE /api/workflows/:id called with ANOTHER operator's token against operator A's resource id (IDOR check)
- Role: operator (tenant B)
- Preconditions: Source: workflows.ts. Two real operators (A, B), each with their own client; A owns the resource under test
- Steps: As operator B, call DELETE /api/workflows/:id substituting operator A's real resource id in the path
- Test data: Operator A's real id for the relevant path param
- Expected: 404/403, never operator A's data or a successful write — CONFIRMED passing (api-tests/idor.test.js, Phase 3 live run)

**AUTH-163** [P1 / Security/Auth] — [Regression guard] GET /api/memory/insights with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: memory.ts. Should be rejected before reaching any handler logic
- Steps: Call GET /api/memory/insights (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-164** [P1 / Security/Auth] — [Regression guard] GET /api/memory/insights with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: memory.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call GET /api/memory/insights with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-165** [P1 / Security/Auth] — [Regression guard] GET /api/ai-sdr/metrics with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: ai-metrics.ts. Should be rejected before reaching any handler logic
- Steps: Call GET /api/ai-sdr/metrics (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-166** [P1 / Security/Auth] — [Regression guard] GET /api/ai-sdr/metrics with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: ai-metrics.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call GET /api/ai-sdr/metrics with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-167** [P1 / Security/Auth] — [Regression guard] GET /api/ai-operator/metrics with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: ai-metrics.ts. Should be rejected before reaching any handler logic
- Steps: Call GET /api/ai-operator/metrics (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-168** [P1 / Security/Auth] — [Regression guard] GET /api/ai-operator/metrics with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: ai-metrics.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call GET /api/ai-operator/metrics with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-169** [P1 / Security/Auth] — [Regression guard] GET /api/ai-engine/metrics with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: ai-metrics.ts. Should be rejected before reaching any handler logic
- Steps: Call GET /api/ai-engine/metrics (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-170** [P1 / Security/Auth] — [Regression guard] GET /api/ai-engine/metrics with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: ai-metrics.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call GET /api/ai-engine/metrics with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-171** [P1 / Security/Auth] — [Regression guard] GET /api/dashboard/metrics with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: ai-metrics.ts. Should be rejected before reaching any handler logic
- Steps: Call GET /api/dashboard/metrics (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-172** [P1 / Security/Auth] — [Regression guard] GET /api/dashboard/metrics with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: ai-metrics.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call GET /api/dashboard/metrics with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-173** [P1 / Security/Auth] — [Regression guard] GET /api/subscription/status with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: subscription.ts. Should be rejected before reaching any handler logic
- Steps: Call GET /api/subscription/status (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-174** [P1 / Security/Auth] — [Regression guard] GET /api/subscription/status with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: subscription.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call GET /api/subscription/status with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-175** [P1 / Security/Auth] — [Regression guard] GET /api/subscription/credits with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: subscription.ts. Should be rejected before reaching any handler logic
- Steps: Call GET /api/subscription/credits (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-176** [P1 / Security/Auth] — [Regression guard] GET /api/subscription/credits with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: subscription.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call GET /api/subscription/credits with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-177** [P1 / Security/Auth] — [Regression guard] POST /api/subscription/top-up with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: subscription.ts. Should be rejected before reaching any handler logic
- Steps: Call POST /api/subscription/top-up (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-178** [P1 / Security/Auth] — [Regression guard] POST /api/subscription/top-up with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: subscription.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call POST /api/subscription/top-up with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-179** [P1 / Security/Auth] — [Regression guard] GET /api/subscription/tools with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: subscription.ts. Should be rejected before reaching any handler logic
- Steps: Call GET /api/subscription/tools (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-180** [P1 / Security/Auth] — [Regression guard] GET /api/subscription/tools with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: subscription.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call GET /api/subscription/tools with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-181** [P1 / Security/Auth] — [Regression guard] POST /api/subscription/check-tool-access with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: subscription.ts. Should be rejected before reaching any handler logic
- Steps: Call POST /api/subscription/check-tool-access (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-182** [P1 / Security/Auth] — [Regression guard] POST /api/subscription/check-tool-access with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: subscription.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call POST /api/subscription/check-tool-access with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-183** [P1 / Security/Auth] — [Regression guard] GET /api/subscription/usage-history with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: subscription.ts. Should be rejected before reaching any handler logic
- Steps: Call GET /api/subscription/usage-history (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-184** [P1 / Security/Auth] — [Regression guard] GET /api/subscription/usage-history with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: subscription.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call GET /api/subscription/usage-history with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-185** [P1 / Security/Auth] — [Regression guard] GET /api/subscription/usage-stats with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: subscription.ts. Should be rejected before reaching any handler logic
- Steps: Call GET /api/subscription/usage-stats (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-186** [P1 / Security/Auth] — [Regression guard] GET /api/subscription/usage-stats with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: subscription.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call GET /api/subscription/usage-stats with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-187** [P1 / Security/Auth] — [Regression guard] GET /api/subscription/plans with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: subscription.ts. Should be rejected before reaching any handler logic
- Steps: Call GET /api/subscription/plans (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-188** [P1 / Security/Auth] — [Regression guard] GET /api/subscription/plans with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: subscription.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call GET /api/subscription/plans with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-189** [P1 / Security/Auth] — [Regression guard] POST /api/subscription/upgrade with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: subscription.ts. Should be rejected before reaching any handler logic
- Steps: Call POST /api/subscription/upgrade (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-190** [P1 / Security/Auth] — [Regression guard] POST /api/subscription/upgrade with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: subscription.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call POST /api/subscription/upgrade with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-191** [P1 / Security/Auth] — [Regression guard] POST /api/subscription/create-payment-intent with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: subscription.ts. Should be rejected before reaching any handler logic
- Steps: Call POST /api/subscription/create-payment-intent (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-192** [P1 / Security/Auth] — [Regression guard] POST /api/subscription/create-payment-intent with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: subscription.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call POST /api/subscription/create-payment-intent with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-193** [P1 / Security/Auth] — [Regression guard] POST /api/subscription/confirm-top-up with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: subscription.ts. Should be rejected before reaching any handler logic
- Steps: Call POST /api/subscription/confirm-top-up (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-194** [P1 / Security/Auth] — [Regression guard] POST /api/subscription/confirm-top-up with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: subscription.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call POST /api/subscription/confirm-top-up with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-195** [P1 / Security/Auth] — [Regression guard] POST /api/subscription/create-checkout-session with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: subscription.ts. Should be rejected before reaching any handler logic
- Steps: Call POST /api/subscription/create-checkout-session (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-196** [P1 / Security/Auth] — [Regression guard] POST /api/subscription/create-checkout-session with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: subscription.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call POST /api/subscription/create-checkout-session with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-197** [P1 / Security/Auth] — [Regression guard] POST /api/subscription/consume-credits with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: subscription.ts. Should be rejected before reaching any handler logic
- Steps: Call POST /api/subscription/consume-credits (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-198** [P1 / Security/Auth] — [Regression guard] POST /api/subscription/consume-credits with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: subscription.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call POST /api/subscription/consume-credits with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-199** [P1 / Security/Auth] — [Regression guard] GET /api/command-center/metrics with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: command-center.ts. Should be rejected before reaching any handler logic
- Steps: Call GET /api/command-center/metrics (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-200** [P1 / Security/Auth] — [Regression guard] GET /api/command-center/metrics with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: command-center.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call GET /api/command-center/metrics with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-201** [P1 / Security/Auth] — [Regression guard] GET /api/command-center/priorities with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: command-center.ts. Should be rejected before reaching any handler logic
- Steps: Call GET /api/command-center/priorities (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-202** [P1 / Security/Auth] — [Regression guard] GET /api/command-center/priorities with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: command-center.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call GET /api/command-center/priorities with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-203** [P1 / Security/Auth] — [Regression guard] GET /api/command-center/recommendations with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: command-center.ts. Should be rejected before reaching any handler logic
- Steps: Call GET /api/command-center/recommendations (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-204** [P1 / Security/Auth] — [Regression guard] GET /api/command-center/recommendations with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: command-center.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call GET /api/command-center/recommendations with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-205** [P1 / Security/Auth] — [Regression guard] GET /api/command-center/live-activity with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: command-center.ts. Should be rejected before reaching any handler logic
- Steps: Call GET /api/command-center/live-activity (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-206** [P1 / Security/Auth] — [Regression guard] GET /api/command-center/live-activity with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: command-center.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call GET /api/command-center/live-activity with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-207** [P1 / Security/Auth] — [Regression guard] GET /api/command-center/health-table with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: command-center.ts. Should be rejected before reaching any handler logic
- Steps: Call GET /api/command-center/health-table (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-208** [P1 / Security/Auth] — [Regression guard] GET /api/command-center/health-table with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: command-center.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call GET /api/command-center/health-table with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-209** [P1 / Security/Auth] — [Regression guard] GET /api/settings with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: settings.ts. Should be rejected before reaching any handler logic
- Steps: Call GET /api/settings (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-210** [P1 / Security/Auth] — [Regression guard] GET /api/settings with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: settings.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call GET /api/settings with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-211** [P1 / Security/Auth] — [Regression guard] PUT /api/settings with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: settings.ts. Should be rejected before reaching any handler logic
- Steps: Call PUT /api/settings (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-212** [P1 / Security/Auth] — [Regression guard] PUT /api/settings with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: settings.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call PUT /api/settings with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-213** [P1 / Security/Auth] — [Regression guard] GET /api/leads with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: leads.ts. Should be rejected before reaching any handler logic
- Steps: Call GET /api/leads (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-214** [P1 / Security/Auth] — [Regression guard] GET /api/leads with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: leads.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call GET /api/leads with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-215** [P2 / Security/Auth] — GET /api/dashboard/metrics should require auth — currently has no auth check in source
- Role: None (anonymous)
- Preconditions: Source: dashboard.ts. Verify whether this exact resolved path is shadowed by an earlier-mounted authenticated router (confirmed true for GET /api/dashboard/metrics — see DEF-005, downgraded to Low/dead-code)
- Steps: Call GET /api/dashboard/metrics with no Authorization header
- Test data: n/a
- Expected: 401 expected unless confirmed shadowed/unreachable (dead code) or confirmed intentionally public — see DASH-002 for the one case already resolved this way

**AUTH-216** [P1 / Security/Auth] — [Regression guard] GET /api/analytics/summary with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: analytics.ts. Should be rejected before reaching any handler logic
- Steps: Call GET /api/analytics/summary (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-217** [P1 / Security/Auth] — [Regression guard] GET /api/analytics/summary with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: analytics.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call GET /api/analytics/summary with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-218** [P1 / Security/Auth] — [Regression guard] GET /api/playbooks with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: playbooks.ts. Should be rejected before reaching any handler logic
- Steps: Call GET /api/playbooks (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-219** [P1 / Security/Auth] — [Regression guard] GET /api/playbooks with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: playbooks.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call GET /api/playbooks with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-220** [P1 / Security/Auth] — [Regression guard] POST /api/playbooks with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: playbooks.ts. Should be rejected before reaching any handler logic
- Steps: Call POST /api/playbooks (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-221** [P1 / Security/Auth] — [Regression guard] POST /api/playbooks with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: playbooks.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call POST /api/playbooks with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-222** [P1 / Security/Auth] — [Regression guard] GET /api/deals with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: deals.ts. Should be rejected before reaching any handler logic
- Steps: Call GET /api/deals (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-223** [P1 / Security/Auth] — [Regression guard] GET /api/deals with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: deals.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call GET /api/deals with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-224** [P1 / Security/Auth] — [Regression guard] POST /api/deals with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: deals.ts. Should be rejected before reaching any handler logic
- Steps: Call POST /api/deals (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-225** [P1 / Security/Auth] — [Regression guard] POST /api/deals with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: deals.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call POST /api/deals with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-226** [P1 / Security/Auth] — [Regression guard] PUT /api/deals/:id with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: deals.ts. Should be rejected before reaching any handler logic
- Steps: Call PUT /api/deals/:id (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-227** [P1 / Security/Auth] — [Regression guard] PUT /api/deals/:id with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: deals.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call PUT /api/deals/:id with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-228** [P2 / Security/IDOR] — [Designed, not yet executed] PUT /api/deals/:id called with ANOTHER operator's token against operator A's resource id (IDOR check)
- Role: operator (tenant B)
- Preconditions: Source: deals.ts. Two real operators (A, B), each with their own client; A owns the resource under test
- Steps: As operator B, call PUT /api/deals/:id substituting operator A's real resource id in the path
- Test data: Operator A's real id for the relevant path param
- Expected: 404 (preferred) or 403 expected — NOT yet executed; real fixtures only built for Campaign/Workflow/Client this pass (see 03-manual-checklist.md)

**AUTH-229** [P1 / Security/Auth] — [Regression guard] GET /api/owners with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: owners.ts. Should be rejected before reaching any handler logic
- Steps: Call GET /api/owners (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-230** [P1 / Security/Auth] — [Regression guard] GET /api/owners with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: owners.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call GET /api/owners with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-231** [P1 / Security/Auth] — [Regression guard] POST /api/owners with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: owners.ts. Should be rejected before reaching any handler logic
- Steps: Call POST /api/owners (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-232** [P1 / Security/Auth] — [Regression guard] POST /api/owners with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: owners.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call POST /api/owners with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-233** [P1 / Security/Auth] — [Regression guard] GET /api/inbox with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: inbox.ts. Should be rejected before reaching any handler logic
- Steps: Call GET /api/inbox (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-234** [P1 / Security/Auth] — [Regression guard] GET /api/inbox with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: inbox.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call GET /api/inbox with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-235** [P1 / Security/Auth] — [Regression guard] POST /api/inbox with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: inbox.ts. Should be rejected before reaching any handler logic
- Steps: Call POST /api/inbox (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-236** [P1 / Security/Auth] — [Regression guard] POST /api/inbox with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: inbox.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call POST /api/inbox with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-237** [P1 / Security/Auth] — [Regression guard] PUT /api/inbox/:id/read with NO Authorization header
- Role: None (anonymous)
- Preconditions: Source: inbox.ts. Should be rejected before reaching any handler logic
- Steps: Call PUT /api/inbox/:id/read (any required path params filled with a syntactically valid but arbitrary id) with no Authorization header
- Test data: n/a
- Expected: 401 Unauthorized, no data leaked in the error body. CONFIRMED passing (Phase 3 live run, 303/303).

**AUTH-238** [P1 / Security/Auth] — [Regression guard] PUT /api/inbox/:id/read with an EXPIRED or malformed JWT
- Role: Expired/invalid token
- Preconditions: Source: inbox.ts. JWT signed with the real JWT_SECRET but exp in the past, and separately a signature-tampered token
- Steps: Call PUT /api/inbox/:id/read with Authorization: Bearer <expired JWT>, then again with a signature-tampered JWT
- Test data: n/a
- Expected: 401 Unauthorized in both cases. CONFIRMED passing (Phase 3 live run).

**AUTH-239** [P2 / Security/IDOR] — [Designed, not yet executed] PUT /api/inbox/:id/read called with ANOTHER operator's token against operator A's resource id (IDOR check)
- Role: operator (tenant B)
- Preconditions: Source: inbox.ts. Two real operators (A, B), each with their own client; A owns the resource under test
- Steps: As operator B, call PUT /api/inbox/:id/read substituting operator A's real resource id in the path
- Test data: Operator A's real id for the relevant path param
- Expected: 404 (preferred) or 403 expected — NOT yet executed; real fixtures only built for Campaign/Workflow/Client this pass (see 03-manual-checklist.md)

**SEC-001** [P1 / Security] — Password is bcrypt-hashed after POST /api/auth/register
- Role: anonymous
- Preconditions: Mock Brevo so register doesn't send a real email
- Steps: Register a new operator; read operators.password_hash directly from the DB
- Test data: email=uat1@test.local pass=Abc12345!
- Expected: password_hash starts with $2a$/$2b$/$2y$ and bcrypt.compare(plaintext, hash) is true; plaintext never stored

**SEC-002** [P1 / Security] — Password is bcrypt-hashed for the Google-OAuth mock-demo auto-create path
- Role: anonymous
- Preconditions: none
- Steps: GET /api/auth/google/callback?code=mock_code_demo; read the resulting operator row's password_hash
- Test data: code=mock_code_demo
- Expected: CONFIRMED (api-tests/security-regression.test.js): password_hash IS a real bcrypt hash here — the defect is the bypass itself (DEF-002), not this account’s hash quality

**SEC-003** [P0 / Security] — DEF-001 (CRITICAL, confirmed live): POST /api/nodes/test-nodes has no auth and stores a plaintext password
- Role: anonymous
- Preconditions: none
- Steps: POST /api/nodes/test-nodes with any prompt; read operators row for node-test@example.com
- Test data: {"prompt":"hello"}
- Expected: CONFIRMED live: 200 with no token; password_hash is the literal string 'test123'

**SEC-004** [P2 / Security] — Password hygiene for the unmounted campaigns-test.ts auto-create path (unreachable today)
- Role: anonymous
- Preconditions: Route is not mounted in index.ts — confirmed via route-matrix generator (0 matches)
- Steps: n/a
- Test data: n/a
- Expected: Confirmed unreachable (404) — if ever mounted, becomes a live duplicate of DEF-001 (plaintext 'testhash')

**SEC-005** [P0 / Security] — DEF-002 (CRITICAL, confirmed live): Google-OAuth mock bypass works regardless of GOOGLE_CLIENT_ID
- Role: anonymous
- Preconditions: Set GOOGLE_CLIENT_ID to a real-looking value (simulating production config)
- Steps: GET /api/auth/google/callback?code=mock_code_demo
- Test data: code=mock_code_demo
- Expected: CONFIRMED live (api-tests/security-regression.test.js): still issues a real session/JWT with GOOGLE_CLIENT_ID set, because the callback branches on the literal code string before any env check

**SEC-006** [P0 / Security] — DEF-002 continued: mock_code_new creates unlimited free operator accounts
- Role: anonymous
- Preconditions: none
- Steps: Call GET /api/auth/google/callback?code=mock_code_new three times in a row
- Test data: code=mock_code_new
- Expected: Each call creates a new operator (google.user.NNNN@example.com) with a valid session/JWT — no limit, no verification

**SEC-007** [P1 / Security] — Rate limiting on POST /api/auth/login is NODE_ENV-gated (as-documented behavior, needs a product call on whether that's acceptable)
- Role: anonymous
- Preconditions: none
- Steps: Send 32 wrong-password login attempts within 15 minutes
- Test data: bad credentials
- Expected: rateLimiter no-ops under NODE_ENV=development by design — confirm it actually fires under production/test NODE_ENV before relying on it there

**SEC-008** [P2 / Security] — Rate limiting on POST /api/auth/register
- Role: anonymous
- Preconditions: none
- Steps: Send 35 register calls within 15 minutes
- Test data: distinct emails each time
- Expected: 429 after the 30th per rateLimiter(15*60*1000,30)

**SEC-009** [P2 / Security] — Rate limiting on POST /api/auth/resend-verification
- Role: anonymous
- Preconditions: none
- Steps: Send 5 resend-verification calls within 5 minutes for the same email
- Test data: unverified test email
- Expected: 429 after the 3rd call per rateLimiter(5*60*1000,3)

**SEC-010** [P0 / Security] — DEF-001 continued: NO rate limiting on POST /api/nodes/test-nodes (LLM-cost endpoint)
- Role: anonymous
- Preconditions: Stub/blank the LLM client so no real Groq call can succeed
- Steps: Send 15 rapid POST /api/nodes/test-nodes calls
- Test data: {"prompt":"x"}
- Expected: CONFIRMED live: never throttled — compounds DEF-001's uncapped-cost exposure

**SEC-011** [P0 / Security] — DEF-002 continued: NO rate limiting on GET /api/auth/google/callback lets mass account creation run at full speed
- Role: anonymous
- Preconditions: none
- Steps: Send 50 rapid calls with code=mock_code_new
- Test data: code=mock_code_new
- Expected: No 429 — same exploit path as SEC-006, just unthrottled

**SEC-012** [P1 / Security] — DEF-004 (HIGH, confirmed live): unsigned webhook payload accepted (Apollo)
- Role: anonymous
- Preconditions: none
- Steps: POST /api/webhooks/apollo with an arbitrary JSON body and no signature header
- Test data: {"event":"fake"}
- Expected: CONFIRMED live (security-regression.test.js): accepted (status < 400) — currently low-impact since the handler logs-and-discards, but confirmed open

**SEC-013** [P1 / Security] — DEF-004 continued: unsigned webhook accepted (Smartlead/HeyReach/Calendly)
- Role: anonymous
- Preconditions: none
- Steps: Repeat SEC-012 for /api/webhooks/smartlead, /heyreach, /calendly
- Test data: arbitrary JSON per provider
- Expected: Same as SEC-012 for each — all confirmed accepted live

**SEC-014** [P1 / Security] — DEF-004 continued: unsigned inbox webhook accepted for an arbitrary clientId
- Role: anonymous
- Preconditions: none
- Steps: POST /api/webhooks/inbox/:clientId/:toolId with arbitrary body
- Test data: clientId=<any UUID>
- Expected: Confirmed accepted live; exact write behavior (does it create a real InboxMessage visible to that tenant?) is tracked separately as INBOX-002 — unconfirmed, needs a real clientId to check against

**SEC-015** [P0 / Security] — DEF-012 (NEW, CRITICAL — billing-integrity risk): Stripe webhook accepts unsigned payloads because the configured secret is a literal placeholder
- Role: anonymous
- Preconditions: STRIPE_WEBHOOK_SECRET in .env is 'whsec_REPLACE...'
- Steps: POST /api/webhooks/stripe with an unsigned arbitrary body
- Test data: {"type":"payment_intent.succeeded"}
- Expected: CONFIRMED live: 200, accepted. stripe-webhook.ts's real signature-verification code path is correct when a real secret is configured — the risk is the explicit "looks like a placeholder, skip verification" fallback, which would let anyone forge a payment_intent.succeeded event and grant themselves free credits via handleTopUpSucceeded() if this placeholder ever ships to a real deploy

**SEC-016** [P2 / Security] — Full audit — every demo/test auto-create code path in the codebase
- Role: n/a
- Preconditions: Static review (Phase 1) + live confirmation (Phase 3)
- Steps: List: (1) auth.ts google/callback mock_code_demo/mock_code_new — reachable, bcrypt-correct, auth-bypass (DEF-002); (2) node-status.ts test-nodes — reachable, plaintext password, no auth, no rate limit (DEF-001); (3) campaigns-test.ts — unreachable, plaintext 'testhash'; (4) campaigns.ts demo-user fallback — confirmed REMOVED in a prior session audit (b071124)
- Test data: n/a
- Expected: List above is complete per repo-wide grep; re-run before final sign-off in case anything new landed

### Tools

**TOOLS-001** [P2 / Functional] — GET /api/tools (catalog) works with no auth — public by design
- Role: anonymous
- Preconditions: none
- Steps: GET /api/tools
- Test data: n/a
- Expected: 200, public catalog only, confirmed

**TOOLS-002** [P1 / Security/IDOR] — [Needs verification, escalate to P0 if confirmed broken] GET /tools/accounts/:clientId tenant scoping
- Role: operator B
- Preconditions: Tool accounts exist for operator A's client
- Steps: GET /tools/accounts/:clientId as B using A's clientId
- Test data: clientId=<A's>
- Expected: Unconfirmed from a single-route read in Phase 1 — if this leaks operator A's connected-tool info (not necessarily raw keys, but account presence/labels) to operator B, escalate severity immediately

**TOOLS-003** [P1 / Security] — [Regression guard] POST /tools/accounts encrypts the API key at rest
- Role: operator
- Preconditions: none
- Steps: Connect a tool with a fake key, read the DB row directly
- Test data: api_key=fake-key-123
- Expected: api_key_encrypted is not the plaintext value; decrypt() round-trips correctly

**TOOLS-004** [P1 / Functional] — Auto (mock-ready) placeholder accounts excluded from 'connected' check server-side too
- Role: operator
- Preconditions: Trigger ensureToolAccountsForPipeline for a client with no real tools connected
- Steps: run a campaign plan once
- Test data: n/a
- Expected: Confirm server-side, not just the frontend's own filter, that placeholders aren't presented as real connections to an API consumer

### Workflows

**WF-001** [P1 / Security/IDOR] — [Regression guard] Owner can CRUD their own workflow; outsider gets 404 on every :id route
- Role: operator A + B
- Preconditions: Workflow owned by A
- Steps: GET/PUT/DELETE /workflows/:id, /:id/runs, /:id/test as B
- Test data: workflowId=<A's>
- Expected: 404 for every one as B

**WF-002** [P1 / Functional/Regression] — [Regression guard] Bare rename does not wipe trigger config
- Role: operator
- Preconditions: Workflow has a real event trigger configured
- Steps: PUT /workflows/:id with only {name}
- Test data: {"name":"Renamed"}
- Expected: triggerType/triggerTool unchanged after

**WF-003** [P1 / Functional] — [Tooling correctness] POST /workflows/:id/test reports real success/failure
- Role: operator
- Preconditions: Workflow has a node that will genuinely fail in test mode (mocked)
- Steps: POST /workflows/:id/test
- Test data: n/a
- Expected: response.success reflects the actual mocked outcome, not hardcoded true

**WF-004** [P0 / Functional] — fireEventTrigger only fires workflows configured for that event+client — core to cross-module Journey 2
- Role: operator
- Preconditions: Workflow X (client A, trigger=deal_created), Workflow Y (client A, trigger=deal_updated)
- Steps: Create a Deal for client A
- Test data: n/a
- Expected: Only Workflow X's run starts, not Y's

**WF-005** [P1 / Functional/KnownGap] — DEF-008 (known, disclosed, carried): a parked 'wait' node never resumes
- Role: operator
- Preconditions: Workflow with a wait-type node reaches that node
- Steps: Run the workflow past the wait node
- Test data: n/a
- Expected: Confirmed known gap: WorkflowRun.status stays 'held' indefinitely, nothing consumes the WorkflowWaitingEvent row

**WF-006** [P2 / Functional/KnownGap] — Known gap: no Apollo-send node exists in the builder's node palette (mirrors DEF-007 on the Workflows side)
- Role: operator
- Preconditions: n/a
- Steps: Inspect the node palette for a tool=apollo send-type action
- Test data: n/a
- Expected: Confirmed: no such node type is offered

**WF-007** [P1 / Security] — [Security hygiene] test-webhook endpoint resolves a stored secret correctly and does not leak it back
- Role: operator
- Preconditions: A send_webhook node with a saved authSecret exists
- Steps: POST /workflows/test-webhook with config.authSecret=SECRET_PLACEHOLDER
- Test data: workflowId+nodeId
- Expected: Real secret used server-side; response never echoes the raw secret

