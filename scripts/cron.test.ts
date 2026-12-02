import test from 'node:test';
import assert from 'node:assert/strict';
import cron from './cron';

test('five-minute extraction trigger never runs hourly integrations or logs task content', async () => {
  const savedFetch = globalThis.fetch, savedLog = console.log;
  const calls: string[] = [], logs: string[] = [];
  globalThis.fetch = async (url, init) => {
    calls.push(String(url));
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer test-secret');
    return Response.json({ success: true, source: 'archive', counts: { pending: 1 }, issues: [{ content: 'PRIVATE EXAMPLE TASK' }] });
  };
  console.log = (...args) => logs.push(JSON.stringify(args));
  try {
    const result = await cron.scheduled({ cron: '*/5 * * * *' } as never, { DEEPLOG_CRON_SECRET: 'test-secret' });
    assert.equal(result.success, true);
    assert.deepEqual(calls, ['https://deeplog.app/api/cron/extract-tasks']);
    assert.ok(logs.every(line => !line.includes('PRIVATE EXAMPLE TASK')));
  } finally { globalThis.fetch = savedFetch; console.log = savedLog; }
});

test('missing credentials and non-HTTPS extraction endpoints never make a request', async () => {
  const savedFetch = globalThis.fetch, savedError = console.error;
  globalThis.fetch = async () => { throw Error('Unexpected network call'); };
  console.error = () => {};
  try {
    assert.equal((await cron.scheduled({ cron: '*/5 * * * *' } as never, {})).success, false);
    assert.equal((await cron.scheduled({ cron: '*/5 * * * *' } as never, { DEEPLOG_CRON_SECRET: 'test', DEEPLOG_EXTRACTION_URL: 'http://example.com' })).success, false);
  } finally { globalThis.fetch = savedFetch; console.error = savedError; }
});
