import { z } from "zod";
import { isConfirmed, type Decision } from "./decisions.ts";
import type { Plan, PlanItem } from "./plan.ts";
import type { Run } from "./runs.ts";

// What a tool reports and the founder confirms (decisions 791, 793 and 795; rows 6 and 7 of the
// plan to 2027-01-19): a decision saved with `capture`, and a plan item a run finished. Nothing
// here is a new file field or a new field on the wire: a decision's source tells who said it, and
// a run's text carries the report as a block, as a result does (call 194).

/**
 * A decision dated before this day was reported before Upstairs asked for a yes. It is confirmed
 * where it stands in the log, so it never beats a choice the founder made since; a later one is
 * confirmed as a new entry, the newest. The migration holds the same day (a test compares them).
 */
export const REPORTED_SINCE = "2027-01-01";

export type DecisionStatus = "confirmed" | "reported";

/** What the read tools say of a decision: only a confirmed one applies against another. */
export function decisionStatus(decision: Decision): DecisionStatus {
  return isConfirmed(decision) ? "confirmed" : "reported";
}

/** A reported decision from before REPORTED_SINCE: it goes on the one card with the list. */
export function isOldReport(decision: Pick<Decision, "date">): boolean {
  return decision.date < REPORTED_SINCE;
}

const FINISHES = "### Finishes: ";
const KEPT_OPEN = "### Kept open, ";
const DONE = "### Done, ";
const BLOCKED = "### Blocked, ";

/** A plan item's text as the block holds it: one line, single spaces. */
export function reportedText(itemText: string): string {
  return itemText.replace(/\s+/gu, " ").trim();
}

/** The block `log_run` puts at the end of a run that finished its plan item. */
export function finishesBlock(itemText: string): string {
  return `${FINISHES}${reportedText(itemText)}`;
}

/** The block the Desk puts at the end of the run when the founder keeps the item open. */
export function keptOpenBlock(date: string): string {
  return `${KEPT_OPEN}${date}, founder`;
}

/**
 * The block the Desk puts at the end of the run when the founder says that the item is done, so
 * next week's item with the same number and words is not asked about again.
 */
export function doneBlock(date: string): string {
  return `${DONE}${date}, founder`;
}

/** The headings that end a report: the founder's two answers, and a later "Blocked" result. */
const ENDS = [KEPT_OPEN, DONE, BLOCKED];

/**
 * The item text a run reports as finished, or undefined. The last of the headings decides: "Kept
 * open" and "Done" answer the report, and a later "Blocked" result withdraws it. Such a line
 * never confirms anything, whoever wrote it: only the item's own `done` in the plan does.
 */
export function reportedItemText(run: Pick<Run, "status" | "text">): string | undefined {
  if (run.status !== "done") return undefined;
  const last = run.text
    .split("\n")
    .findLast((l) => l.startsWith(FINISHES) || ENDS.some((end) => l.startsWith(end)));
  return last?.startsWith(FINISHES) ? last.slice(FINISHES.length).trimEnd() : undefined;
}

/**
 * The runs that report this open item as finished, newest first. The item must still have the
 * words the run named, so an item that got the number later never inherits an old report.
 */
export function reportsOf(item: PlanItem, runs: readonly Run[]): Run[] {
  if (item.done) return [];
  const words = reportedText(item.text);
  return runs.filter((r) => r.plan_item === item.id && reportedItemText(r) === words).reverse();
}

/** The open items of the plan that wait for the founder's yes, with their runs. */
export function reportedDone(plan: Plan, runs: readonly Run[]): { item: PlanItem; runs: Run[] }[] {
  return plan.items
    .map((item) => ({ item, runs: reportsOf(item, runs) }))
    .filter((entry) => entry.runs.length > 0);
}

export const SETTLE_ACTIONS = ["confirm", "discard"] as const;
export type SettleAction = (typeof SETTLE_ACTIONS)[number];

/**
 * POST /api/sync/settle: `npx upstairs decide D4 --confirm` or `--discard` in a folder that has
 * synced, and its undo. `text` is the decision as the folder holds it: the server refuses when
 * its D4 says something else.
 */
export const SyncSettleSchema = z.discriminatedUnion("op", [
  z
    .object({
      op: z.enum(SETTLE_ACTIONS),
      decision: z.number().int().min(1).max(2_147_483_647),
      text: z.string().max(100_000),
    })
    .strict(),
  z.object({ op: z.literal("undo"), event: z.uuid() }).strict(),
]);
export type SyncSettle = z.output<typeof SyncSettleSchema>;

/** The answer: the event (for the undo), and the decision's number now, if one stands. */
export const SyncSettleAnswerSchema = z
  .object({ event: z.uuid(), decision: z.number().int().min(1).optional() })
  .strict();
export type SyncSettleAnswer = z.output<typeof SyncSettleAnswerSchema>;
