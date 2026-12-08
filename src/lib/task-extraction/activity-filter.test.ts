import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { activityFilter, excludeActivity, excludedProjectIds } from './activity-filter';
import { Ledger, type Transcript } from './ledger';
import { ingest, processRecording, type Providers } from './pipeline';

const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 12, minute)).toISOString();
const transcript: Transcript = { id: 'recording', startTime: at(0), endTime: at(30), contents: [
  { type: 'blockquote', content: 'Send proposal.', startTime: at(0), endTime: at(10) },
  { type: 'blockquote', content: 'Run computer command.', startTime: at(10), endTime: at(20) },
  { type: 'blockquote', content: 'Book a table.', startTime: at(20), endTime: at(30) },
] };

test('half-open intervals exclude overlapping speech, preserving adjacent activity', () => {
  const result = excludeActivity(transcript, [{ start_time: at(10), stop_time: at(20) }]);
  assert.deepEqual(result.contents?.map(segment => segment.content), ['Send proposal.', 'Book a table.']);
  assert.equal(transcript.contents?.length, 3);
  assert.equal(excludeActivity(transcript, [{ start_time: at(9), stop_time: at(21) }]).contents?.length, 0);
});
test('running entries and untimed speech use conservative recording bounds', () => {
  assert.equal(excludeActivity(transcript, [{ start_time: at(10), stop_time: null }], Date.parse(at(20))).contents?.length, 2);
  const untimed = { ...transcript, contents: [{ type: 'blockquote', content: 'Untimed speech' }] };
  assert.equal(excludeActivity(untimed, [{ start_time: at(10), stop_time: at(20) }]).contents?.length, 0);
});
test('project IDs are validated and no configuration disables the lookup', () => {
  assert.deepEqual(excludedProjectIds('42, 11,42'), [11, 42]);
  for (const invalid of ['abc', '1,', '-1', '1.5']) assert.throws(() => excludedProjectIds(invalid));
  assert.equal(activityFilter({} as never, 'example-owner', []), undefined);
});
test('excluded speech never reaches either AI pass or delivery; original source remains saved', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'activity-extraction-'));
  try {
    const ledger = new Ledger(directory);
    await ledger.withLock(async () => {
      await ingest(ledger, transcript);
      const providers: Providers = {
        page: async () => ({ transcripts: [], nextCursor: null }),
        prepare: async source => ({ transcript: excludeActivity(source, [{ start_time: at(10), stop_time: at(20) }]), policy: 'test-policy' }),
        extract: async text => { assert.doesNotMatch(text, /computer command/); return ['Send proposal.']; },
        review: async input => { assert.doesNotMatch(input.text, /computer command/); return [{ candidate: 0, keep: true, evidence: 'Send proposal.', reason: 'Outstanding' }]; },
        project: async () => 'example-project', create: async () => 'example-task',
      };
      await processRecording(ledger, (await ledger.record(transcript.id))!, providers);
      const saved = (await ledger.record(transcript.id))!;
      assert.equal(saved.status, 'completed');
      assert.deepEqual(saved.versions[0].transcript, transcript);
      assert.equal(saved.tasks[0].status, 'delivered');
    });
  } finally { await rm(directory, { recursive: true, force: true }); }
});
test('fully excluded recordings complete without AI calls and filter existing pending drafts', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'activity-extraction-'));
  try {
    const ledger = new Ledger(directory);
    await ledger.withLock(async () => {
      await ingest(ledger, transcript);
      const record = (await ledger.record(transcript.id))!;
      record.tasks.push({ id: 'draft', content: 'Run computer command.', version: record.currentVersion, status: 'pending' });
      const unexpected = async (): Promise<never> => { throw Error('Provider must not be called'); };
      await processRecording(ledger, record, {
        prepare: async source => ({ transcript: { ...source, contents: [] }, policy: 'all-excluded' }),
        page: unexpected, extract: unexpected, review: unexpected, create: unexpected, project: unexpected,
      });
      const saved = (await ledger.record(transcript.id))!;
      assert.equal(saved.status, 'completed');
      assert.equal(saved.tasks[0].status, 'filtered');
    });
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('activity lookup is owner/project scoped, paginated and fails closed', async () => {
  let pages = 0;
  const calls: unknown[][] = [];
  const client = { from(table: string) {
    assert.equal(table, 'time_entries');
    const builder = {
      select: (...args: unknown[]) => { calls.push(['select', ...args]); return builder; },
      eq: (...args: unknown[]) => { calls.push(['eq', ...args]); return builder; },
      is: (...args: unknown[]) => { calls.push(['is', ...args]); return builder; },
      in: (...args: unknown[]) => { calls.push(['in', ...args]); return builder; },
      lt: () => builder, or: () => builder, order: () => builder,
      range: async (from: number, to: number) => {
        assert.deepEqual([from, to], pages++ === 0 ? [0, 499] : [500, 999]);
        return { error: null, data: pages === 1 ? Array.from({ length: 500 }, () => ({ start_time: at(10), stop_time: at(20) })) : [] };
      },
    };
    return builder;
  } };
  const result = await activityFilter(client as never, 'example-owner', [11])!(transcript);
  assert.equal(pages, 2);
  assert.equal(result.transcript.contents?.length, 2);
  assert.ok(calls.some(call => JSON.stringify(call) === JSON.stringify(['eq', 'owner_id', 'example-owner'])));
  assert.ok(calls.some(call => JSON.stringify(call) === JSON.stringify(['in', 'project_source_id', [11]])));
  const unavailable = { from() { throw Error('Unavailable'); } };
  await assert.rejects(activityFilter(unavailable as never, 'example-owner', [11])!(transcript));
});
