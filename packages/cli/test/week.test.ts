import { describe, expect, it } from "vitest";
import { localWeekStart } from "../src/week.ts";

// The cases live in packages/core/test/runs.test.ts; the CLI only re-exports the function.
describe("localWeekStart", () => {
  it("is the local week of core", () => {
    expect(localWeekStart(new Date("2026-11-08T23:30:00Z"), 60)).toBe("2026-11-09");
  });
});
