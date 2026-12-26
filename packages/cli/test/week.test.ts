import { describe, expect, it } from "vitest";
import { localWeekStart, newWeekStart } from "../src/week.ts";

// The cases live in packages/core/test/runs.test.ts; the CLI only re-exports the function.
describe("localWeekStart", () => {
  it("is the local week of core", () => {
    expect(localWeekStart(new Date("2026-11-08T23:30:00Z"), 60)).toBe("2026-11-09");
  });
});

describe("newWeekStart", () => {
  // Local times: the founder's own day decides, whatever the machine's zone is.
  it.each([
    ["a Monday", new Date(2026, 11, 21, 0, 5), "2026-12-21"],
    ["a Thursday night", new Date(2026, 11, 24, 23, 55), "2026-12-21"],
    ["a Friday", new Date(2026, 11, 25, 0, 5), "2026-12-28"],
    ["a Saturday", new Date(2026, 11, 26, 12), "2026-12-28"],
    ["a Sunday night", new Date(2026, 11, 27, 23, 55), "2026-12-28"],
    ["a Friday before the new year", new Date(2027, 0, 1, 12), "2027-01-04"],
    ["a Friday before summer time", new Date(2027, 2, 26, 23, 55), "2027-03-29"],
  ])("from %s it is %s", (_day, now, week) => {
    expect(newWeekStart(now)).toBe(week);
  });
});
