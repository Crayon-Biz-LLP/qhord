import { Queue, QueueEvents } from 'bullmq';
import { redisConnection } from './bullmq-setup';

export const workflowQueue = new Queue('workflow-execution', {
  connection: redisConnection as any,
  defaultJobOptions: {
    removeOnComplete: 100,
    removeOnFail: 50,
    delay: 0,
    attempts: 3,
    backoff: {
      type: 'exponential',
      delay: 2000,
    },
  },
});

export const workflowQueueEvents = new QueueEvents('workflow-execution', {
  connection: redisConnection as any,
});

// Recurring job that wakes up parked Delay nodes whose resume time has passed.
// jobId keeps this idempotent across server restarts (BullMQ won't duplicate the repeat).
workflowQueue.add('check-delays', {}, {
  repeat: { every: 60_000 },
  jobId: 'check-delays-repeat',
  removeOnComplete: true,
  removeOnFail: true
}).catch((err) => console.error('[workflow-queue] Failed to schedule check-delays repeat job:', err));

// Recurring job that fires schedule-trigger workflows whose configured time
// has arrived. Without this, a workflow set to run "every Monday" or "on a
// specific date" never actually starts on its own — only manual Run/Test did.
workflowQueue.add('check-scheduled-triggers', {}, {
  repeat: { every: 60_000 },
  jobId: 'check-scheduled-triggers-repeat',
  removeOnComplete: true,
  removeOnFail: true
}).catch((err) => console.error('[workflow-queue] Failed to schedule check-scheduled-triggers repeat job:', err));

// DEF-008: recurring job that resumes parked 'wait' nodes whose timeout
// fallback has elapsed with no matching event. Safe to enable immediately —
// resumeDueWaitTimeouts() only acts on steps carrying a `timeoutAt`, which
// only the fixed wait-node code writes, so any run parked before this
// deploy is structurally skipped rather than mass-resumed on the first scan.
workflowQueue.add('check-wait-timeouts', {}, {
  repeat: { every: 60_000 },
  jobId: 'check-wait-timeouts-repeat',
  removeOnComplete: true,
  removeOnFail: true
}).catch((err) => console.error('[workflow-queue] Failed to schedule check-wait-timeouts repeat job:', err));
