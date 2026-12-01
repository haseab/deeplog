/** Preserve the host's React runtime when CommonJS dependencies enter an ESM bundle. */
export function sharedReactExternals() {
  const shared = /^react(?:-dom)?(?:\/(?:client|server|jsx-runtime|jsx-dev-runtime))?$/;
  return {
    name: 'deeplog-shared-react',
    setup(build) {
      build.onResolve({ filter: shared }, args => args.kind === 'require-call'
        ? { path: args.path, namespace: 'deeplog-shared-react' }
        : { path: args.path, external: true });
      build.onLoad({ filter: /.*/, namespace: 'deeplog-shared-react' }, args => ({
        contents: `import * as shared from ${JSON.stringify(args.path)}; module.exports = shared;`,
        loader: 'js',
      }));
    },
  };
}
