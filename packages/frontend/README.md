# DeepLog frontend

Built directly from the canonical application's browser module graph. There is no
second component tree. Next.js uses the source modules; embedded hosts import this
portable package, its CSS and icon. API routes, credentials and workers are excluded.

Configure optional host callbacks once before mounting with
`configureDeepLogFrontend`. Hosts provide their own `next/navigation` and
`next/image` build adapters and API transport. Defaults preserve website behavior.
The browser's existing storage keys and optimistic editing logic are unchanged.

Build and pack from a clean, released source commit using `npm run frontend:pack`.
The archive includes content hashes and source provenance in `source.json`.
Consumers pin the versioned archive and its SHA-256 checksum, never a machine path.

ESM hosts that externalize React should pass `sharedReactExternals()` from
`@deeplog/frontend/build/shared-react` to esbuild. It converts CommonJS React
consumers into static ESM imports so editor dependencies share the host runtime
without leaving browser-incompatible dynamic `require` calls.
