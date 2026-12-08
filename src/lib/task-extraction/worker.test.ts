import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Ledger, type Recording } from './ledger';
import { ingest } from './pipeline';
import { readWorkerState } from './worker-state';

test('built worker drains consecutive records, publishes stages, and stops cleanly', { timeout: 20_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'extraction-worker-'));
  const ledger = new Ledger(directory);
  let child: ReturnType<typeof spawn> | undefined;
  try {
    for (const id of ['first', 'second']) await ingest(ledger, { id, startTime: '2026-01-01T12:00:00Z', contents: [{ type: 'blockquote', content: 'I will send the proposal.' }] });
    const preload = join(directory, 'mock-provider.mjs');
    await writeFile(preload, `globalThis.fetch = async (url, init) => {
      const path = String(url);
      if (path.includes('/rpc/list_task_extraction_sources')) return Response.json({recordings:[],remainingRecordings:0,waitingRecordings:0});
      if (path.includes('api.openai.com')) {
        const p = JSON.parse(init.body); await new Promise(r=>setTimeout(r,80));
        const r = p.model === 'gpt-6-luna' ? {tasks:['Send the proposal.']} : {decisions:[{candidate:0,keep:true,reason:'Commitment',evidence:'I will send the proposal.'}]};
        return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(r)}}]});
      }
      if (path.includes('/projects/search')) return Response.json({results:[{name:'task-extraction',id:'test-project'}]});
      if (path.endsWith('/tasks')) return Response.json({id:JSON.parse(init.body).description.match(/DeepLog:([^\\]]+)/)[1]});
      throw Error('Unexpected network request');
    };`);
    child = spawn(process.execPath, ['--import', preload, resolve('scripts/limitless/dist/task-extraction-worker.mjs')], {
      env: { NODE_ENV: 'test', PATH: process.env.PATH, TASK_EXTRACTION_DATA_DIR: directory, SUPABASE_URL: 'https://archive.example.com', SUPABASE_SECRET_KEY: 'test', APP_OWNER_ID: 'test-owner', OPENAI_API_KEY: 'test', TODOIST_API_KEY: 'test' },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    const stages = new Set<string>();
    let completed = false;
    for (let i = 0; i < 300; i++) {
      const state = await readWorkerState(ledger);
      if (state?.active) stages.add(state.active.stage);
      const records = await ledger.list<Recording>('record-');
      if (records.every(r => r.status === 'completed') && state?.lastCompleted) { completed = true; break; }
      assert.equal(child.exitCode, null, 'worker exited before draining');
      await delay(20);
    }
    assert.ok(completed, 'both recordings must finish without a scheduled gap');
    assert.ok(stages.has('extract')); assert.ok(stages.has('review'));
    child.kill('SIGTERM'); await once(child, 'exit');
    const stopped = await readWorkerState(ledger);
    assert.equal(stopped?.state, 'stopped'); assert.equal(stopped?.active, undefined);
    assert.ok(stopped?.lastCompleted); assert.equal(child.exitCode, 0);
    const records = await ledger.list<Recording>('record-');
    assert.equal(records.reduce((n, r) => n + r.tasks.filter(t => t.status === 'delivered').length, 0), 2);
  } finally {
    if (child && child.exitCode === null) { child.kill('SIGTERM'); await once(child, 'exit'); }
    await rm(directory, { recursive: true, force: true });
  }
});

test('shutdown during review aborts the request, releases the lock, and retains saved extraction', { timeout: 15_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'extraction-shutdown-'));
  const ledger = new Ledger(directory);
  let child: ReturnType<typeof spawn> | undefined;
  try {
    await ingest(ledger, { id: 'interrupted', startTime: '2026-01-01', contents: [{ type: 'blockquote', content: 'I will send the proposal.' }] });
    const preload = join(directory, 'mock-abort.mjs');
    await writeFile(preload, `globalThis.fetch=async(url,init)=>{
      if(String(url).includes('/rpc/list_task_extraction_sources'))return Response.json({recordings:[],remainingRecordings:0,waitingRecordings:0});
      if(String(url).includes('api.openai.com')){
        if(JSON.parse(init.body).model==='gpt-6-luna')return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({tasks:['Send the proposal.']})}}]});
        return new Promise((resolve,reject)=>init.signal.addEventListener('abort',()=>reject(Error('cancelled')),{once:true}));
      }
      throw Error('Unexpected delivery');
    };`);
    child = spawn(process.execPath, ['--import', preload, resolve('scripts/limitless/dist/task-extraction-worker.mjs')], {
      env: { NODE_ENV: 'test', PATH: process.env.PATH, TASK_EXTRACTION_DATA_DIR: directory, SUPABASE_URL: 'https://archive.example.com', SUPABASE_SECRET_KEY: 'test', APP_OWNER_ID: 'test-owner', OPENAI_API_KEY: 'test', TODOIST_API_KEY: 'test' }, stdio: 'ignore',
    });
    let reviewing = false;
    for (let i = 0; i < 200; i++) {
      if ((await readWorkerState(ledger))?.active?.stage === 'review') { reviewing = true; break; }
      await delay(20);
    }
    assert.ok(reviewing); child.kill('SIGTERM'); await once(child, 'exit');
    assert.equal(child.exitCode, 0);
    const record = (await ledger.record('interrupted'))!;
    assert.deepEqual(record.versions[0].chunks[0].tasks, ['Send the proposal.']);
    assert.equal(record.status, 'failed'); assert.equal(record.retry?.attempts, 1);
    assert.equal((await readWorkerState(ledger))?.state, 'stopped');
    await ledger.withLock(async () => {});
  } finally {
    if (child && child.exitCode === null) { child.kill('SIGTERM'); await once(child, 'exit'); }
    await rm(directory, { recursive: true, force: true });
  }
});

test('built worker excludes configured project intervals before AI or delivery', { timeout: 15_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'extraction-activity-worker-'));
  const ledger = new Ledger(directory);
  let child: ReturnType<typeof spawn> | undefined;
  try {
    await ingest(ledger, { id: 'excluded', startTime: '2026-01-01T12:00:00Z', endTime: '2026-01-01T12:10:00Z',
      contents: [{ type: 'blockquote', content: 'Run the development command.' }] });
    const preload = join(directory, 'mock-activity.mjs');
    await writeFile(preload, `globalThis.fetch = async (url) => {
      const target = new URL(String(url));
      if (target.pathname.includes('/rpc/list_task_extraction_sources')) return Response.json({recordings:[],remainingRecordings:0,waitingRecordings:0});
      if (target.pathname.endsWith('/time_entries') && target.searchParams.get('project_source_id') === 'in.(11)' && target.searchParams.get('owner_id') === 'eq.test-owner') {
        return Response.json([{legacy_id:1,start_time:'2026-01-01T11:00:00Z',stop_time:'2026-01-01T13:00:00Z'}]);
      }
      throw Error('Excluded recording must not reach AI or delivery');
    };`);
    child = spawn(process.execPath, ['--import', preload, resolve('scripts/limitless/dist/task-extraction-worker.mjs')], {
      env: { NODE_ENV: 'test', PATH: process.env.PATH, TASK_EXTRACTION_DATA_DIR: directory,
        SUPABASE_URL: 'https://archive.example.com', SUPABASE_SECRET_KEY: 'test', APP_OWNER_ID: 'test-owner',
        OPENAI_API_KEY: 'test', TODOIST_API_KEY: 'test', TASK_EXTRACTION_EXCLUDED_PROJECT_IDS: '11' }, stdio: 'ignore',
    });
    let completed = false;
    for (let i = 0; i < 200; i++) {
      if ((await ledger.record('excluded'))?.status === 'completed') { completed = true; break; }
      assert.equal(child.exitCode, null);
      await delay(20);
    }
    assert.ok(completed, 'excluded recording must complete without provider calls');
    const record = (await ledger.record('excluded'))!;
    const version = record.versions.find(v => v.hash === record.currentVersion)!;
    assert.equal(version.analysisTranscript?.contents?.length, 0);
    assert.equal(version.chunks.length, 0); assert.equal(record.tasks.length, 0);
    assert.equal(record.versions[0].transcript.contents?.[0].content, 'Run the development command.');
    child.kill('SIGTERM'); await once(child, 'exit'); assert.equal(child.exitCode, 0);
  } finally {
    if (child && child.exitCode === null) { child.kill('SIGTERM'); await once(child, 'exit'); }
    await rm(directory, { recursive: true, force: true });
  }
});
