import { Ledger, readJson } from './ledger';

export interface ExtractionWorkerState {
  schema: 1;
  pid: number;
  state: 'processing' | 'idle' | 'waiting' | 'stopped' | 'error';
  phase: string;
  updatedAt: string;
  retryAt?: number | null;
  active?: { recordedAt: string; recordedUntil?: string; startedAt: string; stageStartedAt: string; stage: 'prepare' | 'extract' | 'review' | 'deliver' };
  lastCompleted?: { recordedAt: string; recordedUntil?: string; completedAt: string };
}
export function readWorkerState(ledger: Ledger) {
  return readJson<ExtractionWorkerState>(ledger.path('worker-progress.json'));
}
