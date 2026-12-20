import { describe, expect, it } from "vitest";
import { MODES, PLAN_DONE_WHEN_MAX, parsePlan, renderPlan, type Plan } from "../src/plan.ts";

const PATH = "upstairs/plan.md";

function planText(item: string): string {
  return `---\nweek_start: 2026-12-14\nitems:\n${item}---\nNotes.\n`;
}

const WITH_FIELDS = planText(
  [
    "  - id: P1",
    "    text: Write the launch article",
    "    agent: wren",
    "    done_when:",
    "      - under 1,200 words",
    "      - one call to action",
    "    mode: standard",
    "    done: false",
    "",
  ].join("\n"),
);

describe("plan items with done_when and mode (format 2, C3 1.1 and 2.3)", () => {
  it("names the three modes", () => {
    expect(MODES).toEqual(["quick", "standard", "flagship"]);
  });

  it("reads both fields at format 2 and writes them back unchanged", () => {
    const parsed = parsePlan(WITH_FIELDS, PATH, 2);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.items[0]).toEqual({
      id: "P1",
      text: "Write the launch article",
      agent: "wren",
      done_when: ["under 1,200 words", "one call to action"],
      mode: "standard",
      done: false,
    });
    const again = parsePlan(renderPlan(parsed.value), PATH, 2);
    expect(again.ok && again.value).toEqual(parsed.value);
  });

  it("refuses both fields at format 1, the default", () => {
    expect(parsePlan(WITH_FIELDS, PATH).ok).toBe(false);
    expect(parsePlan(WITH_FIELDS, PATH, 1).ok).toBe(false);
  });

  it("refuses an unknown mode", () => {
    const text = planText("  - id: P1\n    text: x\n    mode: deep\n    done: false\n");
    expect(parsePlan(text, PATH, 2).ok).toBe(false);
  });

  it(`refuses more than ${PLAN_DONE_WHEN_MAX} done_when lines, an empty one and one with a line break`, () => {
    const lines = (n: number): string =>
      Array.from({ length: n }, (_, i) => `      - line ${i + 1}\n`).join("");
    const item = (body: string): string =>
      planText(`  - id: P1\n    text: x\n    done_when:\n${body}    done: false\n`);
    expect(parsePlan(item(lines(PLAN_DONE_WHEN_MAX)), PATH, 2).ok).toBe(true);
    expect(parsePlan(item(lines(PLAN_DONE_WHEN_MAX + 1)), PATH, 2).ok).toBe(false);
    expect(parsePlan(item('      - ""\n'), PATH, 2).ok).toBe(false);
    expect(parsePlan(item('      - "a\\nb"\n'), PATH, 2).ok).toBe(false);
  });

  it("refuses a done_when line over 200 characters", () => {
    const long = "x".repeat(201);
    const text = planText(
      `  - id: P1\n    text: x\n    done_when:\n      - ${long}\n    done: false\n`,
    );
    expect(parsePlan(text, PATH, 2).ok).toBe(false);
  });

  it("writes an item without the fields as before", () => {
    const plan: Plan = {
      week_start: "2026-12-14",
      small_minutes: 30,
      items: [{ id: "P1", text: "x", done: false }],
      notes: "",
    };
    expect(renderPlan(plan)).not.toMatch(/done_when|mode/);
  });
});
