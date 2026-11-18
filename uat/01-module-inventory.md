# Qhord — Module Inventory (Phase 1)

Reverse-engineered from code (no README exists). "Role" below means `Operator.role`, a free-text field effectively `'admin' | 'operator'`. Most routers apply `requireAuth` via `router.use(requireAuth)` at the top of the file; exceptions are called out explicitly.

---

## 1. Auth & Sessions
**Purpose:** operator signup/login/session management, email verification, 2FA, Google OAuth.
**Frontend:** `/login`, `/signup`, `/verify-email`.
**Backend:** `routes/auth.ts` — `POST /register` (sends a real verification email via Brevo), `POST /login`, `GET /me`, `POST /2fa/setup`, `POST /2fa/verify`, `POST /2fa/login-verify`, `GET /google`, `GET /google/callback`, `GET /verify-email`, `POST /resend-verification`, `GET /sessions`, `POST /sessions/:id/revoke`, `POST /sessions/revoke-all`, `POST /logout`.
**Data:** `Operator`, `OperatorSettings`, `Session`, `Workspace` (created alongside an Operator on register but never used for scoping elsewhere — see defect log).
**Roles:** no role gating at all on auth routes themselves (by nature — you don't have a role before logging in). `requireRole(['admin'])` middleware exists (`middleware/auth.ts`) and is reused by several other modules.
**Depends on:** Brevo (verification email), Google OAuth (optional), bcrypt, JWT.
**Note:** register has a real external side effect (email send) — do not call it against a live Brevo account in automated tests without a sandbox/mock.

## 2. Clients
**Purpose:** the tenant/customer record every other module (campaigns, workflows, tools, leads, deals) hangs off of.
**Frontend:** `/dashboard/clients`, `/dashboard/clients/[id]`.
**Backend:** `routes/clients.ts` — full CRUD, scoped to `created_by_operator_id`.
**Data:** `Client`, `ClientOwner`, `ClientCredit`, `CreditTransaction`.
**Roles:** any authenticated operator; ownership-scoped (an operator only sees/edits their own clients) — admin does not get cross-operator visibility here (inconsistent with Campaigns/Approvals, where admin does see across operators — worth a test case).
**Depends on:** nothing external.

## 3. Tools (connections)
**Purpose:** per-client third-party tool credentials (Apollo, Smartlead, Brevo, Clay, HeyReach, Instantly, HubSpot, Salesforce, Hunter, BetterContacts, Calendly) and the global tool catalog.
**Frontend:** `/dashboard/tools`, plus the "Connect" modal embedded in the campaign builder and client detail page.
**Backend:** `routes/tools.ts` — `GET /` (tool catalog, **not auth-gated**, see defect log), `GET /apollo/status`, `GET /apollo/mailboxes`, `GET /smartlead/mailboxes`, `GET /accounts/:clientId`, `POST /accounts`, `POST /accounts/:id/test`, `PATCH /accounts/:id/config`, `DELETE /accounts/:id`.
**Data:** `Tool` (global catalog), `ClientToolAccount` (per-client credentials, `api_key_encrypted`).
**Roles:** authenticated; no admin-only gating observed.
**Depends on:** `config/encryption.ts` (AES encrypt/decrypt of stored keys), live Apollo/Smartlead calls for status/mailbox checks.
**Cross-cutting:** `ai/pipeline/ensure-tool-accounts.ts`'s `syncToolKeysFromEnv`/`ensureToolAccountsForPipeline` auto-creates placeholder (`account_label: 'Auto (mock-ready)'`) or env-sourced (`'Live (from env)'`) rows for any client the moment a campaign executes — the frontend explicitly filters these placeholders out when deciding what counts as "connected" (`build/page.tsx` `loadConnectedTools`).

## 4. Campaigns (AI-compiled outbound)
**Purpose:** build, approve, and execute multi-step outbound sequences (source → enrich → send) via an LLM-driven compiler.
**Frontend:** `/dashboard/campaigns`, `/dashboard/campaigns/build`.
**Backend:**
- `routes/campaigns.ts` — `POST /plan` (AI compile → `CampaignStep` rows), `GET /`, `POST /draft`, `PATCH /:id/draft`, lead import/dedup/enrich under `/:campaignId/leads/*`.
- `routes/campaigns-test.ts` — a second `/plan` handler, **not mounted in `index.ts`** (dead code, unreachable — confirm intentional or remove).
- AI pipeline: `ai/langgraph/nodes/{parser,architect,validator,executor}-node.ts` → `ai/utils/manifest-builder.ts` (`ManifestBuilder.buildFromIntent`) → `ai/pipeline/action-resolver.ts` (`resolveManifestSteps`) → `services/execution.engine.ts` (`dispatchToTool`).
- Execution: `services/execution.queue.ts` (BullMQ `campaign-execution` queue) → `workers/campaign-worker.ts`.
**Data:** `Campaign`, `CampaignStep`, `Lead`, `ClientCredit`/`CreditTransaction` (consumed non-blocking per step).
**Roles:** ownership-scoped for the builder (`created_by_operator_id`); see Approvals for the admin-visibility layer.
**Depends on:** Groq LLM (via LangChain) for planning, then whichever of Apollo/Hunter/Clay/BetterContacts/Smartlead/Brevo/HeyReach is connected for execution; `EXECUTION_MODE=auto` mock-falls-back per tool if no real key.
**Known, already-confirmed gap (prior session work, not re-tested here, carried into test cases):** the AI compiler only ever emits a real "send" step if Smartlead or Brevo is connected (`manifest-builder.ts` `hasEmailSend`) — Apollo is source/enrich only, with no code path anywhere (compiler, action-resolver, or the Workflows node palette) that sends email through Apollo. A campaign built with only Apollo connected completes "successfully" having sent nothing, and nothing in the UI's channel validation catches that mismatch.

## 5. Approvals
**Purpose:** submit-for-approval / approve / reject gate before a campaign is allowed to execute.
**Frontend:** `/dashboard/approvals`.
**Backend:** `routes/approvals.ts` — `POST /submit`, `POST /review`, `GET /pending`, `GET /history/:campaignId`.
**Data:** `Campaign` (status + audit fields), `CampaignApproval`.
**Roles:** a non-admin operator can submit and approve/reject **their own** campaigns (effectively self-approval); `role: 'admin'` can see and act on **any** operator's pending campaigns. No admin accounts currently exist in the live DB (per prior session check) — self-approval is the only path exercised in practice today.
**Depends on:** `services/execution.queue.ts` to actually kick off execution once approved.

## 6. Execution / Queue (admin operational surface)
**Purpose:** manual trigger of approved campaigns; BullMQ queue pause/resume/clear/status.
**Frontend:** not obviously surfaced in the dashboard nav — appears to be an operational/API-only surface today (confirm with product: is there a hidden admin page?).
**Backend:** `routes/execution.ts` — `POST /trigger` (admin-only, scoped to caller's own campaigns), `GET /status/:campaignId`. `routes/queue.ts` — whole router `requireRole(['admin'])`-gated: `GET /status`, `GET /jobs/:jobId`, `POST /pause`, `POST /resume`, `POST /clear`, `POST /trigger-approved`.
**Data:** `ExecutionQueue` (per-campaign queue-state row), BullMQ's own Redis-side job state.
**Roles:** admin-only throughout.
**Depends on:** Redis/BullMQ directly — `POST /pause` and `POST /clear` act on the **shared, platform-wide** queue; there is no per-tenant isolation. **Do not execute these two against any real/shared environment during UAT** — see test-case notes.

## 7. Workflows (drag-drop automation builder)
**Purpose:** visual node-graph automation (triggers, actions, branches, delays, webhooks) separate from the AI-compiled Campaigns flow.
**Frontend:** `/dashboard/workflows`, builder canvas under `components/dashboard/Workflows/ZapierBuilder.tsx` (uses `@xyflow/react`).
**Backend:** `routes/workflows.ts` — full CRUD + `POST /:id/runs` (real run, fire-and-forget), `POST /:id/test` (synchronous test-mode run with trace), `POST /test-webhook`. Engine: `services/workflowEngine.ts`. Scheduling/event dispatch: `services/trigger-dispatch.ts` (`fireEventTrigger`, `runDueScheduledTriggers`), polled by a repeatable BullMQ job in `queue/workflow-queue.ts`, processed by `workers/workflow-worker.ts`.
**Data:** `Workflow`, `WorkflowNode`, `WorkflowEdge`, `WorkflowRun`, `WorkflowRunStep`, `WorkflowWaitingEvent` (schema exists; nothing resumes a run parked here yet — see known gap below).
**Roles:** ownership-scoped via `client.created_by_operator_id` on every `:id` route (fixed in a prior audit this session; worth a regression test here).
**Depends on:** whatever node actions the graph uses (same tool services as Campaigns), outbound webhook calls (`services/nodes/webhook-request.ts`).
**Known, already-confirmed gap (carried into test cases, not re-fixed here):** `wait`-type nodes never resume — a run that parks on one sits in `held` forever; there's no Apollo send node in the builder's palette at all (same Apollo-can't-send gap as Campaigns, independently confirmed on the Workflows side).

## 8. Leads
**Purpose:** per-campaign/per-client lead records sourced from Apollo/Hunter searches or manual import.
**Frontend:** `/dashboard/leads`.
**Backend:** `routes/leads.ts` — `GET /` only (listing). Creation happens as a side effect of the campaign lead-import/enrich/dedup endpoints in `routes/campaigns.ts`, not through its own POST route.
**Data:** `Lead`.
**Roles:** authenticated (`router.use(requireAuth)`); scoping needs a direct test (does `GET /leads` filter by the caller's own clients, or can any authenticated operator list any lead by varying a query param? — flagged as a test case, not yet confirmed either way from the single-route read).

## 9. Deals / Pipeline
**Purpose:** lightweight CRM-style deal/pipeline tracking, seeded with mock data.
**Frontend:** `/dashboard/pipeline`.
**Backend:** `routes/deals.ts` — `GET /`, `POST /`, `PUT /:id`. Deal creation/update also fires workflow event triggers (`deal_created`/`deal_updated`) per the Workflows audit noted in commit history.
**Data:** `Deal`.
**Roles:** authenticated.

## 10. Inbox (unified)
**Purpose:** aggregated reply/conversation view across channels (email, LinkedIn).
**Frontend:** `/dashboard/inbox`.
**Backend:** `routes/inbox.ts` (legacy/simple messages — `GET /`, `POST /`, `PUT /:id/read`), `routes/unified-inbox.ts` (conversations, mounted at `/api/clients` — `GET /:clientId/inbox/conversations`, sync, mark-read), `routes/inbox-webhooks.ts` (`POST /:clientId/:toolId`, **not auth-gated** — intentional, it's a provider webhook receiver, but has **no signature/secret verification either**, see defect log).
**Data:** `InboxMessage`, `InboxConversation`, `InboxConversationMessage`.
**Depends on:** `services/inbox-sync.service.ts`, optional background sync worker (`workers/inbox-sync.worker.ts`, only started if `INBOX_BACKGROUND_SYNC=true`).

## 11. Provider webhooks (inbound)
**Purpose:** receive Apollo/Smartlead/HeyReach/Calendly event callbacks.
**Backend:** `routes/webhooks.ts` — `POST /apollo`, `POST /smartlead`, `POST /heyreach`, `POST /calendly`. **No auth, no signature verification on any of them.** Per this session's earlier workflow-audit notes, these currently just log-and-discard — low impact today, but flagged because (a) they're open to spoofed/garbage POSTs with no verification at all, and (b) the moment any of them is wired to actually do something (e.g., fire an `email_opened` workflow trigger), spoofing becomes a real way to fake engagement events.

## 12. Billing / Subscription
**Purpose:** plan status, credits, Stripe checkout/top-up, usage stats.
**Frontend:** `/dashboard/billing`, `/dashboard/pricing`.
**Backend:** `routes/subscription.ts` (13 endpoints — status, credits, top-up, tool-access checks, usage history/stats, plan upgrade, Stripe payment-intent/checkout-session, credit consumption), `routes/plans.ts` (`GET /`, **not auth-gated** — plausibly intentional for a public pricing page, confirm with product), `routes/stripe-webhook.ts` (raw-body Stripe webhook, verified via `STRIPE_WEBHOOK_SECRET` — need to confirm signature check is actually present in the handler body, not just the raw-body plumbing in `index.ts`).
**Data:** `Plan`, `ClientCredit`, `CreditTransaction`.
**Depends on:** Stripe (`STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`).

## 13. Dashboards / Analytics / Command Center / AI metrics
**Purpose:** read-only rollups and "AI operator" framing over the same underlying data (campaigns, deals, inbox, executions).
**Frontend:** `/dashboard` (root), `/dashboard/analytics`, `/dashboard/command`, `/dashboard/ai-engine`, `/dashboard/accounts`, `/dashboard/apis`, `/dashboard/executions`.
**Backend:** `routes/dashboard.ts` (`GET /metrics`, **not auth-gated**, see defect log), `routes/analytics.ts` (`GET /summary`), `routes/command-center.ts` (5 endpoints), `routes/ai-metrics.ts` (4 endpoints), `routes/executions.ts` (`GET /`, `POST /`), `routes/memory.ts` (`GET /insights`).
**Data:** reads across `Campaign`, `Deal`, `InboxMessage`, `Execution`/`ExecutionContext`, `Notification`.
**Roles:** mixed — most require auth, `dashboard.ts` does not (see defect log, severity depends on whether `/metrics` takes a client/operator id as a query param and returns real numbers for it without checking ownership — that's the actual exploitable shape if so, worth a dedicated IDOR test case rather than just "missing auth").

## 14. Playbooks
**Purpose:** pre-built campaign templates (seeded, 3 rows).
**Frontend:** `/dashboard/playbooks`.
**Backend:** `routes/playbooks.ts` — `GET /`, `POST /`.
**Data:** `Playbook`.

## 15. Settings
**Purpose:** operator-level preferences (AI tone, auto-pause thresholds, 2FA toggle, etc.).
**Frontend:** `/dashboard/settings`.
**Backend:** `routes/settings.ts` — `GET /`, `PUT /`, both explicitly `requireAuth` per-route (the one file that does it inline rather than via `router.use`).
**Data:** `OperatorSettings`.

## 16. Node testing / LangGraph debug endpoint
**Purpose:** appears to be a developer debug tool for testing the LangGraph parser/architect/validator/executor nodes directly.
**Backend:** `routes/node-status.ts` — `POST /test-nodes`, mounted at `/api/nodes`.
**Severity — Critical, flagged for the defect log:**
- **No authentication at all.**
- On every call it auto-creates (if missing) an operator `node-test@example.com` with `password_hash: 'test123'` — a **literal plaintext string stored in the password hash column**, not a bcrypt hash.
- It directly invokes the real LangGraph campaign compiler (`runCampaignCompiler`, which calls the real Groq LLM) with attacker-controlled `prompt`/`testNodes` input, with no rate limiting — an open, unauthenticated, cost-bearing AI-abuse vector.
Needs a product decision: is this meant to exist in any deployed environment at all, or is it a local-only debug route that should either be deleted, feature-flagged off outside development, or at minimum put behind `requireAuth` + `requireRole(['admin'])` and a hashed password.

---

## Cross-module GTM journeys (for Phase 2 end-to-end test cases)

1. **Lead → Campaign → Approval → Execution → Dashboard.** Client connects Apollo (source) + Brevo/Smartlead (send) → Build a campaign → Build creates a real draft `Campaign` row → leads imported/enriched → Submit for approval → Approve (self or admin) → `ExecutionQueue`/`CampaignStep` move through queued → running → completed(-with-errors)/failed → dashboard/analytics metrics reflect the real outcome.
2. **Deal created/updated → Workflow event trigger → Workflow run.** A Deal is created or updated → `fireEventTrigger('deal_created'/'deal_updated', ...)` → any active Workflow with a matching event trigger starts a real `WorkflowRun` → run processes nodes → terminal status.
3. **Campaign send → Workflow event trigger.** A real email send inside `campaign-worker.ts` (`brevo.send_campaign_now` or `smartlead.update_campaign_status(START)`) fires `email_sent` → any workflow listening for that event (optionally scoped to that campaign/sender) starts a run.
4. **Tool connect → mock/live execution split.** Connecting (or not connecting) a real API key for a tool changes whether `execution.engine.ts` actually calls the provider or returns a mock response — this is the backbone of almost every "did it actually do the thing" test case below and needs to be verified for each tool, not assumed from the Brevo-specific work already done this session.
5. **Inbox reply → sentiment/tag → (not currently) workflow trigger.** Confirmed in code: `email_opened`/`email_clicked`/`email_replied`/`email_bounced` event triggers exist in the trigger-dispatch allow-list but are **never fired anywhere** — `routes/webhooks.ts` logs and discards, so this journey is currently a dead end by design, not a bug, but worth a "Needs confirmation" test case on whether that's intentional for this release.

## Open questions (need product/business confirmation — not guessed)
- Is `routes/campaigns-test.ts` dead code to delete, or was it meant to be mounted?
- Is `GET /api/dashboard/metrics` intentionally public, or missing `requireAuth` by oversight? Does it accept a client/operator identifier that would make it an IDOR rather than just an auth gap?
- Is `GET /api/plans` intentionally public (pricing page)? If so, is `GET /api/tools` (tool catalog) meant to be public too, or was `router.use(requireAuth)` just placed after the first route by mistake?
- Is `node-status.ts` / `POST /api/nodes/test-nodes` meant to exist in any non-local environment?
- Product intent for Apollo: should it ever be a real send channel (needs a UI for picking/creating a real Apollo sequence + manifest-builder/action-resolver wiring), or is "Apollo = source/enrich only" the permanent, intended design? This changes whether the earlier-session finding is a bug or a documentation gap.
- Is self-approval (an operator approving their own submitted campaign) intended long-term, or only acceptable because no admin accounts exist yet in this environment?
