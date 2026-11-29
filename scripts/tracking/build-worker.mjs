import {build} from 'esbuild';
await build({entryPoints:['scripts/tracking/sync-worker.ts'],outfile:'scripts/tracking/dist/sync-worker.mjs',bundle:true,platform:'node',format:'esm',target:'node22',packages:'external'});
