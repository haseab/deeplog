import { activityFilter } from '../../src/lib/task-extraction/activity-filter';
import { mkdir } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';
import { atomicJson, Ledger, LedgerBusyError, ledgerDirectory } from '../../src/lib/task-extraction/ledger';
import { discoverArchive, extractionArchive } from '../../src/lib/task-extraction/archive';
import { createProviders } from '../../src/lib/task-extraction/providers';
import { runQueueStep } from '../../src/lib/task-extraction/queue';
import { readWorkerState, type ExtractionWorkerState } from '../../src/lib/task-extraction/worker-state';

const stop = new AbortController();
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => stop.abort());
const ledger = new Ledger(ledgerDirectory());
await mkdir(ledger.directory, { recursive: true, mode: 0o700 });
const previous = await readWorkerState(ledger);
const progress: ExtractionWorkerState = { schema: 1, pid: process.pid, state: 'idle', phase: 'Starting catch-up', updatedAt: new Date().toISOString(), lastCompleted: previous?.lastCompleted };
let writes = Promise.resolve();
function publish() {
  progress.updatedAt = new Date().toISOString();
  const snapshot = structuredClone(progress);
  writes = writes.then(() => atomicJson(ledger.path('worker-progress.json'), snapshot));
  return writes;
}
await publish();
const heartbeat = setInterval(() => { void publish().catch(() => stop.abort()); }, 10_000);
const archive = extractionArchive();
const prepare = activityFilter(archive.client, archive.owner);
const providers = createProviders({ limitless: '', openai: process.env.OPENAI_API_KEY!, todoist: process.env.TODOIST_API_KEY || '' }, stop.signal);
const staged = <T>(stage: NonNullable<ExtractionWorkerState['active']>['stage'], action: () => Promise<T>) => async () => {
  if (progress.active) { progress.active.stage = stage; progress.active.stageStartedAt = new Date().toISOString(); }
  progress.phase = { prepare: 'Preparing recording', extract: 'Extracting candidates', review: 'Reviewing tasks', deliver: 'Delivering approved tasks' }[stage];
  await publish();
  return action();
};
const monitored = { ...providers,
  prepare: prepare ? (transcript: Parameters<typeof prepare>[0]) => staged('prepare', () => prepare(transcript))() : undefined,
  extract: (text: string) => staged('extract', () => providers.extract(text))(),
  review: (input: Parameters<typeof providers.review>[0]) => staged('review', () => providers.review(input))(),
  project: () => staged('deliver', () => providers.project())(),
  create: (task: Parameters<typeof providers.create>[0]) => staged('deliver', () => providers.create(task))(),
};
let discoveryAfter = 0;
try {
  while (!stop.signal.aborted) {
    try {
      if (Date.now() >= discoveryAfter) {
        progress.state = 'processing'; progress.phase = 'Discovering saved transcripts'; delete progress.active; await publish();
        try {
          const archive = extractionArchive();
          await ledger.withLock(() => discoverArchive(ledger, archive.client, archive.owner, { maxPages: 1, deadline: Date.now() + 15_000 }));
        } catch (error) {
          if (!(error instanceof LedgerBusyError)) console.error('task_extraction_discovery_unavailable');
        }
        discoveryAfter = Date.now() + 60_000;
      }
      if (stop.signal.aborted) break;
      const result = await runQueueStep(ledger, monitored, {
        draftOnly: process.env.TASK_EXTRACTION_DELIVERY_PAUSED === 'true',
        onStart: async record => {
          const v = record.versions.find(v => v.hash === record.currentVersion)!;
          progress.state = 'processing'; progress.phase = 'Preparing recording'; progress.retryAt = null;
          const startedAt = new Date().toISOString();
          progress.active = { recordedAt: v.transcript.startTime, recordedUntil: v.transcript.endTime, startedAt, stageStartedAt: startedAt, stage: 'prepare' };
          await publish();
        },
      });
      delete progress.active;
      if (result.kind === 'processed') {
        if (result.completedAt) progress.lastCompleted = { recordedAt: result.recordedAt, recordedUntil: result.recordedUntil, completedAt: result.completedAt };
        progress.state = 'idle'; progress.phase = 'Continuing catch-up'; await publish();
        continue;
      }
      progress.state = 'idle'; progress.phase = 'Watching for saved transcripts'; progress.retryAt = result.retryAt; await publish();
    } catch (error) {
      delete progress.active;
      progress.state = error instanceof LedgerBusyError ? 'waiting' : 'error';
      progress.phase = error instanceof LedgerBusyError ? 'Waiting for existing extraction' : 'Catch-up needs attention';
      await publish();
      if (!(error instanceof LedgerBusyError)) console.error('task_extraction_cycle_unavailable');
    }
    await wait(progress.state === 'error' ? 30_000 : 5_000, undefined, { signal: stop.signal }).catch(() => {});
  }
} finally {
  clearInterval(heartbeat); delete progress.active; progress.state = 'stopped'; progress.phase = 'Catch-up stopped';
  await publish();
}
