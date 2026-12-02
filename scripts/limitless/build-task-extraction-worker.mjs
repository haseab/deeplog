import {build} from 'esbuild';
await build({entryPoints:['scripts/limitless/task-extraction-worker.ts'],outfile:'scripts/limitless/dist/task-extraction-worker.mjs',bundle:true,platform:'node',format:'esm',target:'node22',packages:'external'});
