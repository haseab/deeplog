import {fileURLToPath} from 'node:url';
import {defineConfig} from 'vitest/config';
export default defineConfig({resolve:{alias:{'@':fileURLToPath(new URL('./src',import.meta.url))}},test:{include:['src/lib/tracking/operation-diagnostics.test.ts','src/lib/offline-writes.test.ts','src/lib/save-trace.test.ts']}});
