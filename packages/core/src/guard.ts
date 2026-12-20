import { z } from "zod";
import type { Agent } from "./agent.ts";
import type { Plan, PlanItem } from "./plan.ts";
import { findItem } from "./plan-logic.ts";
import { fail, issuesFromZod, ok, type Result } from "./result.ts";

export type GuardTask = {
  text: string;
  plan_item?: string;
  agent?: string;
  estimate_minutes?: number;
};
export type GuardVerdict =
  | { result: "on_plan"; plan_item: string }
  | { result: "small" }
  | { result: "off_plan"; reason: string };

export const GUARD_RUBRIC = [
  "Decide if this task belongs to this week's plan.",
  "Answer on_plan with the plan item id if the task moves one of the open items below.",
  "Answer small if the task takes less than {small_minutes} minutes and moves nothing else.",
  "Answer off_plan with one sentence that says why, if neither is true.",
  "The agent's goal helps you read the task; it does not make a task on_plan.",
  "Do not start an off_plan task. Park it with park_idea. Ask the founder only when it blocks an open plan item.",
  "Only the founder can choose to do an off_plan task anyway.",
].join("\n");

function openItem(plan: Plan, id: string): PlanItem | undefined {
  const item = findItem(plan, id);
  return item && !item.done ? item : undefined;
}

export function preClassify(
  task: GuardTask,
  plan: Plan,
): GuardVerdict | { result: "needs_judgement" } {
  // Only an explicit plan_item counts; an id written in the task text is for the judge to read.
  if (task.plan_item !== undefined) {
    const item = openItem(plan, task.plan_item);
    const sameAgent =
      item?.agent === undefined || task.agent === undefined || item.agent === task.agent;
    if (item && sameAgent) return { result: "on_plan", plan_item: item.id };
  }
  const minutes = task.estimate_minutes;
  if (
    typeof minutes === "number" &&
    Number.isFinite(minutes) &&
    minutes >= 0 &&
    minutes < plan.small_minutes
  ) {
    return { result: "small" };
  }
  return { result: "needs_judgement" };
}

/** One line per value: a newline in plan or agent text cannot forge a rubric line. */
function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

export function guardRubric(plan: Plan, agent: Agent | undefined): string {
  const lines = [GUARD_RUBRIC.replaceAll("{small_minutes}", String(plan.small_minutes)), ""];
  const open = plan.items.filter((item) => !item.done);
  if (open.length === 0) {
    lines.push("Open plan items: none");
  } else {
    lines.push("Open plan items:");
    for (const item of open) lines.push(`- ${item.id}: ${oneLine(item.text)}`);
  }
  if (agent) {
    const who = `${oneLine(agent.name)} (${oneLine(agent.role)})`;
    lines.push("", `Agent: ${who}, goal: ${oneLine(agent.goal)}`);
  }
  return lines.join("\n");
}

/** A sentence ends with . ! or ? followed by a space or the end of the text. */
const SENTENCE_END = /[.!?](?= |$)/g;

/** Takes a trimmed reason: one line, at most 200 characters, no sentence end before the last one. */
function isOneSentence(reason: string): boolean {
  if (reason.length < 1 || reason.length > 200) return false;
  if (/[\r\n]/.test(reason)) return false;
  return [...reason.matchAll(SENTENCE_END)].every((m) => m.index === reason.length - 1);
}

const VerdictSchema = z.discriminatedUnion("result", [
  z.object({ result: z.literal("on_plan"), plan_item: z.string() }).strict(),
  z.object({ result: z.literal("small") }).strict(),
  z
    .object({
      result: z.literal("off_plan"),
      reason: z.string().trim().refine(isOneSentence, "reason must be one sentence"),
    })
    .strict(),
]);

export function parseVerdict(input: unknown, plan: Plan): Result<GuardVerdict> {
  const parsed = VerdictSchema.safeParse(input);
  if (!parsed.success) return { ok: false, issues: issuesFromZod("guard", parsed.error) };
  const verdict = parsed.data;
  if (verdict.result === "on_plan" && !openItem(plan, verdict.plan_item)) {
    return fail("guard", `plan item ${verdict.plan_item} is not open in this week's plan`);
  }
  return ok(verdict);
}
