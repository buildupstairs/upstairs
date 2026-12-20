import type { ToolName } from "../../src/mcp/index.ts";

/**
 * One call per tool on the core Lumen fixture (`lumenState()` or
 * `lumenFolder()`). `valid` is answered ok, with `message` and every key of
 * `keys` in its body; `invalid` is refused as invalid_input.
 */
export type ToolCase = {
  tool: ToolName;
  valid: Record<string, unknown>;
  keys: string[];
  invalid?: Record<string, unknown>;
};

/** The ten tools, in TOOL_ORDER. */
export const TOOL_CASES: readonly ToolCase[] = [
  {
    tool: "get_company_context",
    valid: {},
    keys: ["company", "plan", "team", "decisions", "desk", "how_to_work"],
  },
  {
    tool: "search_memory",
    valid: { query: "customers" },
    keys: ["items"],
    invalid: { query: "a" },
  },
  {
    tool: "get_agent_brief",
    valid: { agent: "juno" },
    keys: ["agent", "plan_items"],
    invalid: { agent: "" },
  },
  {
    tool: "get_card",
    valid: { card: "G07" },
    keys: ["card", "company"],
    invalid: { card: "7" },
  },
  {
    tool: "check_plan",
    valid: { task: "Write the second onboarding article", plan_item: "P1" },
    keys: ["result", "plan_week"],
    invalid: { task: "" },
  },
  {
    tool: "park_idea",
    valid: {
      idea: "A referral reward for studios that bring a friend.",
      reason: "Not on this week's plan.",
    },
    keys: ["id"],
    invalid: { idea: "x", reason: "x" },
  },
  {
    tool: "capture",
    valid: {
      kind: "decision",
      text: "New studios pay €59 a month from December.",
      origin: "founder",
    },
    keys: ["saved"],
    invalid: { kind: "decision", text: "x", origin: "founder" },
  },
  {
    tool: "send_upstairs",
    valid: {
      kind: "approve",
      room: "growth",
      title: "Post about 15 studios",
      why_now: "Lumen reached 15 paying studios this week.",
      content: "Fifteen studios now run their books on Lumen.",
    },
    keys: ["code"],
    invalid: {
      kind: "decision",
      room: "growth",
      title: "Post about 15 studios",
      why_now: "Lumen reached 15 paying studios this week.",
      content: "Fifteen studios now run their books on Lumen.",
    },
  },
  {
    tool: "report_result",
    valid: { card: "G07", status: "ready", content: "The draft is tighter now." },
    keys: ["card"],
    invalid: { status: "ready", content: "x" },
  },
  {
    tool: "log_run",
    valid: {
      task: "Outline the second onboarding article",
      agent: "juno",
      plan_item: "P1",
      minutes: 20,
    },
    keys: ["id"],
    invalid: { task: "Outline", minutes: -1 },
  },
];
