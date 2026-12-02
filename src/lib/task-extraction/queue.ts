import { event, Ledger, type Recording } from './ledger';
import { processRecording, type Providers } from './pipeline';
import { hasUnfinishedAnalysis } from './quality';

export function eligibleForQueue(record: Recording, draftOnly = false) {
  if (record.status === 'completed' || record.status === 'skipped') return false;
  const version = record.versions.find(v => v.hash === record.currentVersion);
  return Boolean(version && (hasUnfinishedAnalysis(version) || record.tasks.some(task =>
    task.status === 'sending' || (!draftOnly && task.status === 'pending' && task.version === record.currentVersion))));
}

export async function runQueueStep(ledger: Ledger, providers: Providers, options: {
  draftOnly?: boolean; now?: () => number; onStart?: (record: Recording) => Promise<void>;
} = {}) {
  const now = options.now ?? Date.now;
  return ledger.withLock(async () => {
    const records = (await ledger.list<Recording>('record-')).filter(r => eligibleForQueue(r, options.draftOnly));
    const ready = records.filter(r => !r.retry || Date.parse(r.retry.notBefore) <= now())
      .sort((a, b) => (a.events.at(-1)?.at ?? '').localeCompare(b.events.at(-1)?.at ?? '') || a.id.localeCompare(b.id));
    const record = ready[0];
    if (!record) return { kind: 'idle' as const, retryAt: records.reduce<number | null>((next, r) =>
      r.retry ? Math.min(next ?? Infinity, Date.parse(r.retry.notBefore)) : next, null) };
    await options.onStart?.(record);
    // Provider calls keep their own timeouts. There is no batch admission
    // deadline between a recording's extraction, review and durable delivery.
    await processRecording(ledger, record, providers, { draftOnly: options.draftOnly });
    if (record.status === 'failed') {
      const attempts = (record.retry?.attempts ?? 0) + 1;
      record.retry = { attempts, notBefore: new Date(now() + Math.min(3_600_000, 30_000 * 2 ** Math.min(attempts - 1, 7))).toISOString() };
    } else {
      delete record.retry;
      if (record.status === 'completed') event(record, 'recording_completed');
    }
    await ledger.saveRecord(record);
    const version = record.versions.find(v => v.hash === record.currentVersion)!;
    return { kind: 'processed' as const, status: record.status, recordedAt: version.transcript.startTime,
      recordedUntil: version.transcript.endTime, completedAt: record.status === 'completed' ? new Date(now()).toISOString() : undefined,
      retryAt: record.retry ? Date.parse(record.retry.notBefore) : null };
  });
}
