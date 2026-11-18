# Local setup (worked out from code — no README exists anywhere in this repo)

## Stack
- Backend: Express + TypeScript, Prisma ORM, PostgreSQL (Neon in practice), BullMQ + Redis (Upstash in practice), JWT auth, LangChain/LangGraph (Groq) for the AI campaign compiler.
- Frontend: Next.js 14 (App Router) + React 18, Tailwind, @xyflow/react (workflow builder canvas), axios.
- Queues/workers run in-process inside the backend's `index.ts` (not a separate service) — `campaignWorker` and `workflowWorker` are constructed as side effects of importing `src/workers/*.ts`.

## Prerequisites
- Node.js (repo uses `@types/node ^22`, developed against Node 20+).
- A PostgreSQL database reachable via `DATABASE_URL`.
- A Redis instance reachable via `REDIS_URL` (BullMQ requires blocking commands — a real Redis or Upstash works; some serverless Redis proxies do not support blocking ops).

## Install
```
cd backend && npm install
cd ../frontend && npm install
```

## Environment
Copy `backend/.env.example` → `backend/.env` and fill in real values. **Do not reuse the `REDIS_URL` value already present in `.env.example`/`.env` for a new environment — see the Critical finding in `uat/UAT-REPORT.md` about this being a live leaked credential.**

Required for anything to boot:
- `DATABASE_URL`, `JWT_SECRET`, `BCRYPT_SALT_ROUNDS`, `ENCRYPTION_SECRET`, `REDIS_URL`.

Required for real (non-mock) third-party execution — all optional, `EXECUTION_MODE=auto` falls back to mock per-tool when a key is missing:
- `APOLLO_API_KEY`, `HUNTER_API_KEY`, `BREVO_API_KEY` + `BREVO_SENDER_EMAIL` (+ verified/authenticated sender in Brevo), `BETTERCONTACTS_API_KEY`, `CALENDLY_API_KEY`.
- Smartlead, Clay, HeyReach, Instantly, HubSpot, Salesforce have **no env-level key** — they're bring-your-own-key per client, added through the Tools UI (`ClientToolAccount`), not `.env`.

Frontend: copy `frontend/.env.example` → `frontend/.env.local`. The example file only documents `NEXT_PUBLIC_API_BASE_URL`, which `next.config.js`'s server-side rewrite reads — but the actual client-side axios instance (`src/lib/api.ts`) reads a *different* variable, `NEXT_PUBLIC_API_URL`, and falls back to a same-origin relative `/api` if it's unset. Setting only the documented var leaves client-side calls silently depending on the rewrite being configured right. Set both for local dev to be safe:
```
NEXT_PUBLIC_API_URL=http://localhost:4000/api
NEXT_PUBLIC_API_BASE_URL=http://localhost:4000/api
```

## Database
```
cd backend
npx prisma generate
npx prisma migrate deploy   # applies prisma/migrations/20261111000000_baseline (the only real migration — see gap below)
npm run seed                # optional: seeds Tool catalog, 3 Playbooks, 3 Plans, a default admin+client, mock Deals/Inbox messages
```
The seed script's default admin (`admin@qhord.com`) is created with a hardcoded `password_hash` string that does not correspond to any documented plaintext password — see defect log (you cannot log in as this seeded admin without resetting its password directly in the DB).

## Run
```
cd backend && npm run dev     # ts-node-dev, http://localhost:4000, also starts the BullMQ workers in-process
cd frontend && npm run dev    # next dev, http://localhost:3000
```
Health check: `GET http://localhost:4000/api/health` → `{"status":"ok"}`.

## Docker (self-hosted) alternative
`docker-compose.yml` at repo root spins up Postgres 16, Redis 7, backend, frontend. Backend's Dockerfile runs `prisma migrate deploy` on container start. Frontend's `NEXT_PUBLIC_API_URL` is baked in at **build** time via a Docker build arg (Next.js inlines `next.config.js` rewrite destinations at build time) — changing it at runtime via the `environment:` block alone does nothing; you must rebuild the frontend image.

## Test users
There is no seeded, known-password test user for any role. For UAT we create our own via direct DB insert (bcrypt hash of a known password) rather than through `/api/auth/register`, because register sends a real verification email through Brevo — see `02-test-cases.md` auth section.

Roles: `Operator.role` is a free-text string, effectively `'admin' | 'operator'` (type `OperatorRole`). There is no workspace-scoped / multi-tenant-team role model wired into the JWT despite a `Workspace` model existing in the schema — see defect log.
