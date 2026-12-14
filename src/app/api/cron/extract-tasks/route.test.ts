import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { NextRequest } from 'next/server';
import { GET, POST } from './route';
import { ingest } from '@/lib/task-extraction/pipeline';
import { Ledger, ledgerDirectory } from '@/lib/task-extraction/ledger';

const envNames = ['TASK_EXTRACTION_EXCLUDED_PROJECT_IDS', 'TASK_EXTRACTION_WORKER_ENABLED', 'CRON_SECRET', 'TASK_EXTRACTION_DATA_DIR', 'LIMITLESS_API_KEY', 'OPENAI_API_KEY', 'TODOIST_API_KEY', 'VERCEL', 'RAILWAY_ENVIRONMENT_ID', 'RAILWAY_VOLUME_MOUNT_PATH', 'SUPABASE_URL', 'SUPABASE_SECRET_KEY', 'APP_OWNER_ID', 'TASK_EXTRACTION_DELIVERY_PAUSED'];
async function fixture(action: (directory: string) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), 'deeplog-route-'));
  const saved = Object.fromEntries(envNames.map(name => [name, process.env[name]]));
  const originalFetch = globalThis.fetch;
  try {
    for (const name of envNames) delete process.env[name];
    Object.assign(process.env, { CRON_SECRET: 'test-secret', TASK_EXTRACTION_DATA_DIR: directory, OPENAI_API_KEY: 'test', TODOIST_API_KEY: 'test', SUPABASE_URL: 'https://archive.example.com', SUPABASE_SECRET_KEY: 'test', APP_OWNER_ID: 'example-owner' });
    globalThis.fetch = async () => { throw Error('Unexpected network request'); };
    await action(directory);
  } finally {
    globalThis.fetch = originalFetch;
    for (const [name, value] of Object.entries(saved)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
    await rm(directory, { recursive: true, force: true });
  }
}
// Model durable source receipts while provider calls remain fully mocked.
function mockProviders(handler: typeof fetch) {
  const acknowledged = new Set<string>();
  globalThis.fetch = async (url, init) => {
    const path = String(url);
    if (path.includes('/rpc/acknowledge_task_extraction_sources')) {
      for (const id of JSON.parse(String(init?.body)).p_ids) acknowledged.add(id);
      return Response.json(null);
    }
    if (path.includes('/rpc/list_task_extraction_sources')) {
      const batch = await (await handler(url, init)).json();
      const recordings = batch.recordings.filter((record: { id: string }) => !acknowledged.has(record.id));
      return Response.json({ recordings, remainingRecordings: recordings.length, waitingRecordings: 0 });
    }
    return handler(url, init);
  };
}
function request(body?: unknown, authorized = true, suffix = '') {
  return new NextRequest(`http://localhost:3020/api/cron/extract-tasks${suffix}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { ...(authorized ? { Authorization: 'Bearer test-secret' } : {}), 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

test('route rejects missing authentication, default secrets, malformed requests, flags and ranges', () => fixture(async () => {
  assert.equal((await GET(request(undefined, false))).status, 401);
  assert.equal((await POST(request({}, false))).status, 401);
  delete process.env.CRON_SECRET;
  assert.equal((await POST(request({}))).status, 401);
  process.env.CRON_SECRET = 'test-secret';
  for (const body of [null, [], { draftOnly: 'false' }, { startDate: 'bad' }, { endDate: '2026-11-01' }, { startDate: '2026-11-03', endDate: '2026-11-01' }, { testTranscript: '' }, { testTranscript: 'test', createTestTasks: true }]) {
    assert.equal((await POST(request(body))).status, 400);
  }
}));

test('Railway must use its mounted volume; real extraction refuses Vercel', () => fixture(async directory => {
  process.env.VERCEL = '1';
  assert.equal((await POST(request({}))).status, 500);
  delete process.env.VERCEL;
  process.env.RAILWAY_ENVIRONMENT_ID = 'environment';
  assert.throws(ledgerDirectory, /attached Railway volume/);
  process.env.RAILWAY_VOLUME_MOUNT_PATH = directory;
  assert.equal(ledgerDirectory(), directory);
  delete process.env.TASK_EXTRACTION_DATA_DIR;
  assert.equal(ledgerDirectory(), join(directory, 'task-extraction'));
  process.env.TASK_EXTRACTION_DATA_DIR = `${directory}-different`;
  assert.throws(ledgerDirectory, /attached Railway volume/);
}));

test('discovery, draft review, legacy linking and subsequent delivery survive separate requests', () => fixture(async () => {
  let aiCalls = 0, creates = 0;
  mockProviders(async (url, init) => {
    const path = String(url);
    if (path.includes('list_task_extraction_sources')) return Response.json({ recordings: [{ id: 'rec', startTime: new Date().toISOString(), contents: [{ type: 'blockquote', content: 'Send a contract.' }] }] });
    if (path.includes('openai.com')) {
      aiCalls++;
      const payload = JSON.parse(String(init?.body));
      const result = payload.model === 'gpt-6-luna' ? { tasks: ['Send contract', 'Book review'] } : {
        decisions: [0, 1].map(candidate => ({ candidate, keep: true, reason: 'Pending commitment', evidence: 'Send a contract.' })),
      };
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(result) } }] });
    }
    if (path.includes('projects/search')) return Response.json({ results: [{ name: 'task-extraction', id: 'project' }] });
    if (path.endsWith('/tasks')) { creates++; return Response.json({ id: 'created' }); }
    throw Error('unexpected URL');
  });
  assert.equal((await POST(request({ discoveryOnly: true }))).status, 200);
  assert.equal(aiCalls, 0); assert.equal(creates, 0);
  assert.equal((await POST(request({ draftOnly: true }))).status, 200);
  const report = await (await GET(request())).json();
  assert.equal(report.counts.pending, 1); assert.equal(aiCalls, 2); assert.equal(creates, 0);
  const task = report.issues[0].tasks[0];
  assert.equal((await POST(request({ resolveDelivery: { recordingId: 'rec', taskId: task.id, todoistId: 'legacy-task' } }))).status, 200);
  assert.equal((await POST(request({}))).status, 200);
  assert.equal((await POST(request({}))).status, 200);
  assert.equal(creates, 1); assert.equal(aiCalls, 2);
  const final = await GET(request(undefined, true, '?recordingId=rec'));
  assert.equal(final.headers.get('Cache-Control'), 'no-store');
  assert.equal((await final.json()).status, 'completed');
}));

test('route reports uncertain deliveries and rejects concurrent writes while status stays readable', () => fixture(async directory => {
  const ledger = new Ledger(directory);
  await ledger.withLock(async () => {
    assert.equal((await GET(request())).status, 200);
    assert.equal((await POST(request({}))).status, 409);
  });
  mockProviders(async (url, init) => {
    if (String(url).includes('list_task_extraction_sources')) return Response.json({ recordings: [{ id: 'rec', startTime: new Date().toISOString(), contents: [{ type: 'blockquote', content: 'Task' }] }] });
    if (String(url).includes('openai')) {
      const payload = JSON.parse(String(init?.body));
      const result = payload.model === 'gpt-6-luna' ? { tasks: ['Task'] } : {
        decisions: [{ candidate: 0, keep: true, reason: 'Pending commitment', evidence: 'Task' }],
      };
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(result) } }] });
    }
    if (String(url).includes('projects/search')) return Response.json({ results: [{ name: 'task-extraction', id: 'project' }] });
    throw Error('lost response');
  });
  const response = await POST(request({}));
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.equal(body.success, false); assert.equal(body.counts.needs_review, 1);
}));

test('cron resumes pending quality review after enumeration and only delivers approved tasks', () => fixture(async directory => {
  const ledger = new Ledger(directory);
  await ingest(ledger, { id: 'quality', startTime: '2026-11-01', contents: [{ type: 'blockquote', content: 'Go to the room. I will send Alex the contract Friday.' }] });
  const record = (await ledger.record('quality'))!;
  record.versions[0].chunks[0].tasks = ['Go to the room.', 'Send Alex the contract Friday.'];
  await ledger.saveRecord(record);
  let reviews = 0;
  const created: string[] = [];
  mockProviders(async (url, init) => {
    const path = String(url);
    if (path.includes('list_task_extraction_sources')) return Response.json({ recordings: [] });
    if (path.includes('openai')) {
      assert.equal(JSON.parse(String(init?.body)).model, 'gpt-6.1-sol'); reviews++;
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ decisions: [
        { candidate: 0, keep: false, reason: 'Transient direction', evidence: '' },
        { candidate: 1, keep: true, reason: 'Concrete pending commitment', evidence: 'I will send Alex the contract Friday.' },
      ] }) } }] });
    }
    if (path.includes('projects/search')) return Response.json({ results: [{ name: 'task-extraction', id: 'project' }] });
    if (path.endsWith('/tasks')) { created.push(JSON.parse(String(init?.body)).content); return Response.json({ id: 'created' }); }
    throw Error('Unexpected network request');
  });
  const response = await POST(request({}));
  assert.equal(response.status, 200); assert.equal(reviews, 1);
  assert.deepEqual(created, ['Send Alex the contract Friday.']);
  assert.equal((await ledger.record('quality'))!.status, 'completed');
}));

test('server delivery pause applies to scheduler requests while retaining reviewed drafts', () => fixture(async () => {
  process.env.TASK_EXTRACTION_DELIVERY_PAUSED = 'true';
  delete process.env.TODOIST_API_KEY;
  mockProviders(async (url, init) => {
    const path = String(url);
    if (path.includes('list_task_extraction_sources')) return Response.json({ recordings: [{ id: 'paused', startTime: new Date().toISOString(), contents: [{ type: 'blockquote', content: 'I will send the proposal.' }] }] });
    if (path.includes('openai.com')) {
      const result = JSON.parse(String(init?.body)).model === 'gpt-6-luna' ? { tasks: ['Send proposal'] } : {
        decisions: [{ candidate: 0, keep: true, reason: 'Outstanding obligation', evidence: 'I will send the proposal.' }],
      };
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(result) } }] });
    }
    throw Error('Unexpected provider request during delivery pause');
  });
  const response = await POST(request({}));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('X-Extraction-Discovery'), 'archive-receipts-v1');
  const report = await response.json();
  assert.equal(report.deliveryPaused, true);
  assert.equal(report.source, 'archive');
  assert.equal(report.deliveredTasks, 0);
  assert.equal(report.issues[0].tasks[0].status, 'pending');
  assert.equal((await (await GET(request())).json()).deliveryPaused, true);
}));

test('archive discovery failure is visible and never falls back to the legacy source', () => fixture(async () => {
  const hosts = new Set<string>();
  globalThis.fetch = async url => {
    hosts.add(new URL(String(url)).hostname);
    return Response.json({ message: 'Database is unavailable' }, { status: 503 });
  };
  const response = await POST(request({ discoveryOnly: true }));
  assert.equal(response.status, 503);
  const report = await response.json();
  assert.equal(report.success, false);
  assert.match(report.discoveryError, /Archive discovery is unavailable/);
  assert.deepEqual([...hosts], ['archive.example.com']);
}));


test('worker-managed scheduler and status remain readable during an active recording', () => fixture(async directory => {
  process.env.TASK_EXTRACTION_WORKER_ENABLED = 'true';
  const ledger = new Ledger(directory);
  await ingest(ledger, { id: 'busy', startTime: '2026-01-01', contents: [{ type: 'blockquote', content: 'I will send the proposal.' }] });
  await ledger.withLock(async () => {
    const scheduled = await POST(request({}));
    assert.equal(scheduled.status, 202); assert.equal((await scheduled.json()).workerManaged, true);
    const status = await GET(request()); assert.equal(status.status, 200);
    assert.equal((await status.json()).counts.pending, 1);
  });
}));


test('cron excludes configured project activity before analysis and delivery', () => fixture(async () => {
  process.env.TASK_EXTRACTION_EXCLUDED_PROJECT_IDS = '11';
  mockProviders(async url => {
    const target = new URL(String(url));
    if (target.pathname.endsWith('/list_task_extraction_sources')) return Response.json({ recordings: [{
      id: 'excluded-activity', startTime: '2026-01-01T12:00:00Z', endTime: '2026-01-01T12:10:00Z',
      contents: [{ type: 'blockquote', content: 'Run the development command.' }],
    }] });
    if (target.pathname.endsWith('/time_entries')) {
      assert.equal(target.searchParams.get('project_source_id'), 'in.(11)');
      assert.equal(target.searchParams.get('owner_id'), 'eq.example-owner');
      return Response.json([{ legacy_id: 1, start_time: '2026-01-01T11:00:00Z', stop_time: '2026-01-01T13:00:00Z' }]);
    }
    assert.fail('excluded speech must not reach AI or Todoist');
  });
  const response = await POST(request({ startDate: '2026-01-01T00:00:00Z', endDate: '2026-01-02T00:00:00Z' }));
  assert.equal(response.status, 200);
  const record = await (await GET(request(undefined, true, '?recordingId=excluded-activity'))).json();
  assert.equal(record.status, 'completed'); assert.equal(record.tasks.length, 0);
  const version = record.versions.find((v: { hash: string }) => v.hash === record.currentVersion);
  assert.equal(version.analysisTranscript.contents.length, 0);
}));

test('transcript IDs and legacy aliases use the same existing ledger and reprocessing history', () => fixture(async directory => {
  const ledger = new Ledger(directory);
  await ledger.withLock(() => ingest(ledger, { id: 'source', startTime: '2026-11-01', contents: [{ type: 'blockquote', content: 'Send contract.' }] }));
  for (const field of ['reprocessTranscriptId', 'reprocessRecordingId']) {
    assert.equal((await POST(request({ [field]: 'source' }))).status, 200);
    assert.equal((await POST(request({ [field]: null }))).status, 400);
  }
  const canonical = await (await GET(request(undefined, true, '?transcriptId=source'))).json();
  const legacy = await (await GET(request(undefined, true, '?recordingId=source'))).json();
  assert.deepEqual(canonical, legacy);
  assert.equal(canonical.id, 'source'); assert.equal(canonical.versions.length, 3);
  assert.equal(canonical.versions[0].transcript.contents[0].content, 'Send contract.');
  const missing = await GET(request(undefined, true, '?transcriptId=missing'));
  assert.equal(missing.status, 404); assert.equal((await missing.json()).error, 'Transcript not found');
}));
