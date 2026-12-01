import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import { createRequire } from 'node:module';

// TypeScript is a declared development dependency. Transpile the worker without
// network access; the fake transport below never contacts external services.
const require = createRequire(import.meta.url);
const ts = require('typescript');

test('hourly worker retains active jobs and omits retired dashboard jobs', async () => {
  const exports = {};
  const requests = [];
  const source = ts.transpileModule(readFileSync(new URL('./cron.ts', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  class ScheduledDate extends Date {
    getUTCHours() { return 6; }
  }
  vm.runInNewContext(source, {
    exports, Date: ScheduledDate, URL,
    console: { log() {}, warn() {}, error() {} },
    fetch: async (url, init) => {
      requests.push({ url: String(url), method: init?.method });
      return new Response('{}');
    },
  });
  const result = await exports.default.scheduled({}, {
    RETRACE_BEARER_TOKEN: 'test-feedback-token',
    DEEPLOG_CRON_SECRET: 'test-extraction-secret',
    DEEPLOG_EXTRACTION_URL: 'https://extraction.example.com/api/cron/extract-tasks',
  });
  assert.equal(requests.length, 3);
  assert.ok(requests.every(request => request.method === 'POST'));
  assert.equal(result.tasksRun.feedbackSync, true);
  assert.equal(result.tasksRun.taskExtraction, true);
  assert.equal('metrics' in result.tasksRun, false);
  assert.equal('scopeAdjustment' in result.tasksRun, false);
});
