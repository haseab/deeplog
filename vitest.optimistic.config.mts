import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
export default defineConfig({
  esbuild: { jsx: "automatic" },
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: {
    include: [
      "mobile-tracking-ui.test.tsx",
      "mobile-entry-card.test.tsx",
      "tracking-home.test.tsx",
      "mobile-current-entry.test.tsx",
      "entry-search-ui.test.ts",
      "bulk-transactions-ui.test.ts",
      "description-worker.test.ts",
      "optimistic-entries.test.ts",
      "split-entry-dialog.test.ts",
      "responsive-editors.test.ts",
      "src/lib/description-completions.test.ts",
      "src/lib/description-context-ranking.test.ts",
      "src/lib/description-sections.test.ts",
      "src/lib/frontend-runtime.test.ts",
      "src/lib/editor-security.test.ts",
    ],
  },
});
