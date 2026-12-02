import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Ledger, LedgerBusyError } from './ledger';
import { ingest, type Providers } from './pipeline';
import { runQueueStep } from './queue';

const providers = (overrides: Partial<Providers> = {}): Providers => ({
  page: async () => ({ transcripts: [], nextCursor: null }),
  extract: async () => ['Send the proposal.'],
  review: async ({ text, candidates }) => candidates.map((_, candidate) => ({ candidate, keep: true, reason: 'Explicit commitment', evidence: text })),
  project: async () => 'test-project', create: async task => `test-${task.id}`, ...overrides,
});
async function fixture(action: (ledger: Ledger) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), 'extraction-queue-'));
  try { await action(new Ledger(directory)); } finally { await rm(directory, { recursive: true, force: true }); }
}
let order = 0;
async function add(ledger: Ledger, id: string) {
  await ingest(ledger, { id, startTime: '2026-01-01T12:00:00Z', contents: [{ type: 'blockquote', content: 'I will send the proposal.' }] });
  const record = (await ledger.record(id))!; record.events[0].at = new Date(1_600_000_000_000 + order++).toISOString(); await ledger.saveRecord(record);
}

test('a recording finishes all stages after thirty seconds, then the next starts immediately', () => fixture(async ledger => {
  await add(ledger, 'first'); await add(ledger, 'second');
  let now = Date.now(), created = 0;
  const p = providers({ extract: async () => { now += 60_000; return ['Send the proposal.']; },
    review: async ({ text }) => { now += 180_000; return [{ candidate: 0, keep: true, reason: 'Commitment', evidence: text }]; },
    create: async task => { created++; return task.id; } });
  const first = await runQueueStep(ledger, p, { now: () => now });
  assert.equal(first.kind, 'processed'); assert.equal((await ledger.record('first'))?.status, 'completed');
  const second = await runQueueStep(ledger, p, { now: () => now });
  assert.equal(second.kind, 'processed'); assert.equal(created, 2);
}));

test('one failed recording backs off durably while healthy records continue', () => fixture(async ledger => {
  await add(ledger, 'broken'); await add(ledger, 'healthy');
  let reviews = 0, extracts = 0, now = Date.now();
  const p = providers({ extract: async () => { extracts++; return ['Send the proposal.']; }, review: async () => { if (++reviews === 1) throw Error('provider timeout'); return [{ candidate: 0, keep: false, reason: 'Already done', evidence: '' }]; } });
  await runQueueStep(ledger, p, { now: () => now });
  const broken = (await ledger.record('broken'))!;
  assert.equal(broken.status, 'failed'); assert.equal(broken.retry?.attempts, 1);
  assert.ok(Date.parse(broken.retry!.notBefore) > now);
  await runQueueStep(new Ledger(ledger.directory), p, { now: () => now });
  assert.equal((await ledger.record('healthy'))?.status, 'completed');
  const idle = await runQueueStep(ledger, p, { now: () => now }); assert.equal(idle.kind, 'idle');
  now = Date.parse(broken.retry!.notBefore);
  await runQueueStep(ledger, p, { now: () => now });
  assert.equal((await ledger.record('broken'))?.status, 'completed'); assert.equal(extracts, 2);
  assert.equal((await ledger.record('broken'))?.retry, undefined);
}));

test('repeated failures increase their own delay without rerunning saved extraction', () => fixture(async ledger => {
  await add(ledger, 'broken'); let now = Date.now(), extracts = 0;
  const p = providers({ extract: async () => { extracts++; return ['Send the proposal.']; }, review: async () => { throw Error('invalid evidence'); } });
  await runQueueStep(ledger, p, { now: () => now });
  now = Date.parse((await ledger.record('broken'))!.retry!.notBefore);
  await runQueueStep(ledger, p, { now: () => now });
  const retry = (await ledger.record('broken'))!.retry!;
  assert.equal(retry.attempts, 2); assert.equal(Date.parse(retry.notBefore) - now, 60_000); assert.equal(extracts, 1);
}));

test('delivery pause analyzes once and waits, then reuses the review when resumed', () => fixture(async ledger => {
  await add(ledger, 'draft'); let ai = 0, sent = 0;
  const p = providers({ extract: async () => { ai++; return ['Send the proposal.']; }, create: async task => { sent++; return task.id; } });
  await runQueueStep(ledger, p, { draftOnly: true });
  assert.equal((await runQueueStep(ledger, p, { draftOnly: true })).kind, 'idle');
  assert.equal(sent, 0);
  await runQueueStep(ledger, p);
  assert.equal(ai, 1); assert.equal(sent, 1); assert.equal((await ledger.record('draft'))?.status, 'completed');
}));

test('uncertain delivery is never replayed while other recordings continue', () => fixture(async ledger => {
  await add(ledger, 'uncertain'); await add(ledger, 'healthy'); let calls = 0;
  const p = providers({ create: async task => { if (++calls === 1) throw Error('lost response'); return task.id; } });
  await runQueueStep(ledger, p); await runQueueStep(ledger, p);
  assert.equal((await ledger.record('uncertain'))?.status, 'needs_review'); assert.equal(calls, 2);
  assert.equal((await runQueueStep(ledger, p)).kind, 'idle');
}));

test('concurrent worker and request share the existing exclusive ledger lock', () => fixture(async ledger => {
  await add(ledger, 'one'); let release!: () => void, started!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const entered = new Promise<void>(resolve => { started = resolve; });
  const active = runQueueStep(ledger, providers({ extract: async () => { started(); await gate; return []; } }));
  await entered;
  await assert.rejects(runQueueStep(new Ledger(ledger.directory), providers()), LedgerBusyError);
  release(); await active;
}));
