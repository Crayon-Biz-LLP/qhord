import express from 'express';
import cors from 'cors';
import 'dotenv/config';
import authRoutes from './routes/auth';
import clientRoutes from './routes/clients';
import toolRoutes from './routes/tools';
import executionRoutes from './routes/executions';
import planRoutes from './routes/plans';
import campaignRoutes from './routes/campaigns';
import approvalRoutes from './routes/approvals';
import campaignExecutionRoutes from './routes/execution';
import aiMetricsRoutes from './routes/ai-metrics';
import subscriptionRoutes from './routes/subscription';
import commandCenterRoutes from './routes/command-center';
import queueRoutes from './routes/queue';
import workflowRoutes from './routes/workflows';
import memoryRoutes from './routes/memory';
import settingsRoutes from './routes/settings';
import leadsRoutes from './routes/leads';
import dashboardRoutes from './routes/dashboard';
import analyticsRoutes from './routes/analytics';
import playbooksRoutes from './routes/playbooks';
import dealsRoutes from './routes/deals';
import ownersRoutes from './routes/owners';
import inboxRoutes from './routes/inbox';
import unifiedInboxRoutes from './routes/unified-inbox';
import inboxWebhookRoutes from './routes/inbox-webhooks';
import webhookRoutes from './routes/webhooks';
import stripeWebhookRoutes from './routes/stripe-webhook';
import { prisma } from './lib/prisma';
import { campaignWorker } from './workers/campaign-worker';
import { workflowWorker } from './workers/workflow-worker';
// Neither binding is otherwise referenced in this file. Under
// `ts-node --transpile-only` (used by `npm run dev` and in CI), TypeScript's
// per-file transpile has no visibility into these modules' side effects
// (constructing the real BullMQ Worker that processes jobs, and registering
// the recurring queue jobs in workflow-queue.ts) and silently ELIDES an
// import whose binding is never used as a value — so both imports above
// were never actually executed in dev, and neither worker, nor any
// recurring job (delays, scheduled triggers, DEF-008 wait-timeouts),
// has been running. A real `tsc` build (`npm run build`/`npm start`) isn't
// affected — only `transpileModule`-based tooling behaves this way.
void campaignWorker;
void workflowWorker;

const app = express();
app.set('trust proxy', 1);

const allowedOrigins = [
  process.env.FRONTEND_URL,
  'https://qhord-frontend.vercel.app',
  'http://localhost:3000'
].filter(Boolean) as string[];

app.use(cors({
  origin: (origin, callback) => {
    if (!origin) {
      callback(null, true);
      return;
    }
    const cleanOrigin = origin.replace(/\/$/, '');
    const cleanAllowedOrigins = allowedOrigins.map(o => o.replace(/\/$/, ''));
    if (cleanAllowedOrigins.includes(cleanOrigin)) {
      callback(null, true);
    } else {
      callback(null, false);
    }
  },
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  credentials: true,
  optionsSuccessStatus: 200
}));
// Stripe webhooks must use raw body — register BEFORE express.json()
app.use('/api/webhooks/stripe', express.raw({ type: 'application/json' }), stripeWebhookRoutes);

// DEF-004: Smartlead and Calendly webhook signature verification needs the
// EXACT bytes that were sent — parsing then re-serializing JSON can change
// byte-for-byte content and break the signature. Capture the raw body
// alongside the normal parsed req.body (every other route keeps working
// exactly as before).
app.use(express.json({
  limit: '1mb',
  verify: (req, _res, buf) => {
    (req as express.Request & { rawBody?: Buffer }).rawBody = buf;
  },
}));

app.get('/api/health', async (_req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ status: 'ok' });
  } catch (err) {
    console.error('Health check error', err);
    res.status(500).json({ status: 'error' });
  }
});

app.use('/api/auth', authRoutes);
app.use('/api/clients', clientRoutes);
app.use('/api/clients', unifiedInboxRoutes);
app.use('/api/tools', toolRoutes);
app.use('/api/executions', executionRoutes);
app.use('/api/plans', planRoutes);
app.use('/api/campaigns', campaignRoutes);
app.use('/api/approvals', approvalRoutes);
app.use('/api/execution', campaignExecutionRoutes);
app.use('/api/queue', queueRoutes);
app.use('/api/workflows', workflowRoutes);
app.use('/api/memory', memoryRoutes);
app.use('/api/subscription', subscriptionRoutes);
app.use('/api/command-center', commandCenterRoutes);
app.use('/api/settings', settingsRoutes);
app.use('/api/leads', leadsRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/analytics', analyticsRoutes);
app.use('/api/playbooks', playbooksRoutes);
app.use('/api/deals', dealsRoutes);
app.use('/api/owners', ownersRoutes);
app.use('/api/inbox', inboxRoutes);
app.use('/api/webhooks/inbox', inboxWebhookRoutes);
app.use('/api/webhooks', webhookRoutes);

// DEF-020: aiMetricsRoutes is mounted broadly at bare '/api' (its own
// routes live under /ai-sdr, /ai-operator, /ai-engine, /dashboard — not
// under /api/ai-metrics), with an unconditional requireAuth inside it.
// Express runs that requireAuth for EVERY /api/* request that reaches
// this mount, not just paths matched by ai-metrics' own routes — so it
// used to sit ABOVE webhooks.ts/inbox-webhooks.ts and swallow their
// (intentionally public, signature-verified instead) traffic with a
// blanket 401 before those handlers were ever reached. Moving it to the
// end means every more-specific mount above gets first look, exactly as
// each of them already expects; only truly-unmatched paths (ai-metrics'
// own routes) still reach it. This also stops it shadowing dashboard.ts's
// own /metrics route (DEF-005) as a side effect.
app.use('/api', aiMetricsRoutes);

// Optional: background inbox sync (BullMQ + Redis). Off by default so the app
// runs without Redis; enable with INBOX_BACKGROUND_SYNC=true.
if (process.env.INBOX_BACKGROUND_SYNC === 'true') {
  void import('./workers/inbox-sync.worker').then(({ inboxSyncWorker }) => {
    void inboxSyncWorker;
  });
  void import('./queue/inbox-queue').then(({ scheduleInboxSync }) =>
    scheduleInboxSync().catch((err) =>
      console.error('Failed to schedule inbox background sync:', err),
    ),
  );
}

const port = parseInt(process.env.PORT || '4000', 10);

app.listen(port, () => {
  // eslint-disable-next-line no-console
  console.log(`Backend listening on port ${port}`);
});

