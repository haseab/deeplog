import {fileURLToPath} from "node:url";
import {defineConfig} from "vitest/config";
export default defineConfig({esbuild:{jsx:"automatic"},resolve:{alias:{"@":fileURLToPath(new URL("./src",import.meta.url))}},test:{include:["src/lib/device-sync/*.test.ts","src/hooks/use-device-protections.test.tsx","src/components/pending-timer-versions.test.tsx"]}});
