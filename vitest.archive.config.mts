import {fileURLToPath} from "node:url";
import {defineConfig} from "vitest/config";
export default defineConfig({
 esbuild:{jsx:"automatic"},
 resolve:{alias:{"@":fileURLToPath(new URL("./src",import.meta.url))}},
 test:{include:["pendant-history-ui.test.tsx","src/lib/archive/*.test.ts","src/lib/collection/*.test.ts","scripts/limitless/*.test.mjs"]}
});
