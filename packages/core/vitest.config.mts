import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // Many tests write whole company folders. On a busy Mac that took one past the default 5
    // seconds and stopped a release (2026-12-26), so the limit catches a hang, not a slow disk.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
