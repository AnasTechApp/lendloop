import { defineConfig } from "vitest/config";

// Needs a running n8n; see e2e/automation.e2e.test.ts.
export default defineConfig({
  test: {
    environment: "node",
    server: { deps: { inline: ["convex-test"] } },
    include: ["e2e/**/*.e2e.test.ts"],
    testTimeout: 60_000,
    fileParallelism: false,
  },
});
