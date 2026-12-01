import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { sharedReactExternals } from './shared-react.mjs';

test('CommonJS React consumers share ESM host imports without runtime require', async () => {
  const result = await build({
    stdin: { contents: 'const r = require("react"); const j = require("react/jsx-runtime"); const d = require("react-dom"); export const hooks = [r.useState, j.jsx, d.createPortal];', resolveDir: process.cwd() },
    bundle: true, format: 'esm', write: false, plugins: [sharedReactExternals()],
  });
  const script = result.outputFiles[0].text;
  assert.doesNotMatch(script, /\brequire\(["']react/);
  assert.doesNotMatch(script, /__require\(["']react/);
  assert.match(script, /from "react"/);
  let resolved = script;
  for (const name of ['react', 'react/jsx-runtime', 'react-dom']) {
    resolved = resolved.replaceAll(JSON.stringify(name), JSON.stringify(import.meta.resolve(name)));
  }
  const imported = await import(`data:text/javascript,${encodeURIComponent(resolved)}`);
  const react = await import('react');
  const jsx = await import('react/jsx-runtime');
  const dom = await import('react-dom');
  assert.deepEqual(imported.hooks, [react.useState, jsx.jsx, dom.createPortal]);
});
