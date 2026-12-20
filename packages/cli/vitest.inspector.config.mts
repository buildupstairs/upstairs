import { defineConfig } from "vitest/config";

// The MCP Inspector checks (pnpm mcp:inspect, on demand): the built CLI over
// stdio through npx @modelcontextprotocol/inspector. pnpm test does not run
// them; test:inspector builds dist/cli.js first.
export default defineConfig({
  test: {
    include: ["test/inspector/**/*.inspector.ts"],
    testTimeout: 60_000,
    // The first npx run may download the Inspector.
    hookTimeout: 300_000,
  },
});
