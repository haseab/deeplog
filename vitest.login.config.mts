import {fileURLToPath} from "node:url";
import {defineConfig} from "vitest/config";
export default defineConfig({esbuild:{jsx:"automatic"},resolve:{alias:{"@":fileURLToPath(new URL("./src",import.meta.url))}},test:{include:["src/lib/auth/*.test.ts","pendant-history-ui.test.tsx","src/app/api/limitless/extraction-preview/route.test.ts","src/app/api/cron/summarize-time-entries/route.test.ts"]}});
