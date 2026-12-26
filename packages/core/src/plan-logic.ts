import type { Plan, PlanItem } from "./plan.ts";
import { fail, ok, type Result } from "./result.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

export function weekStart(date: Date): string {
  const midnight = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
  const sinceMonday = (date.getUTCDay() + 6) % 7;
  return new Date(midnight - sinceMonday * DAY_MS).toISOString().slice(0, 10);
}

/**
 * The founder's local calendar date for `now`, as `YYYY-MM-DD`. `offsetMinutes`
 * is the local time minus UTC (Brussels in winter `60`, Los Angeles `-480`);
 * without it the local time of this machine is used.
 */
export function localDate(now: Date, offsetMinutes?: number): string {
  if (offsetMinutes === undefined) {
    return new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()))
      .toISOString()
      .slice(0, 10);
  }
  return new Date(now.getTime() + offsetMinutes * 60 * 1000).toISOString().slice(0, 10);
}

/**
 * The Monday of the founder's local calendar week for `now`, as `YYYY-MM-DD`.
 * The interview skill writes the plan's `week_start` from the local date, so
 * everything that reads the week does so the same way.
 */
export function localWeekStart(now: Date, offsetMinutes?: number): string {
  // The local calendar date, placed at UTC midnight so the arithmetic has no
  // daylight saving step.
  return weekStart(new Date(`${localDate(now, offsetMinutes)}T00:00:00Z`));
}

/** A plan for a later week counts as current: the founder planned ahead. */
export function isPlanCurrentFor(plan: Plan, thisWeek: string): boolean {
  return plan.week_start >= thisWeek;
}

export function isPlanCurrent(plan: Plan, today: Date): boolean {
  return plan.week_start === weekStart(today);
}

/**
 * The next free number of the plan. `taken` are ids that count too although the plan does not
 * hold them: an item left in an old week whose number a card or a run still names.
 */
export function nextItemId(plan: Plan, taken: Iterable<string> = []): string {
  let max = 0;
  for (const id of [...plan.items.map((item) => item.id), ...taken]) {
    const n = Number(id.slice(1));
    if (Number.isInteger(n) && n > max) max = n;
  }
  return `P${max + 1}`;
}

export function addItem(
  plan: Plan,
  item: { text: string; agent?: string },
  taken: Iterable<string> = [],
): Plan {
  const added: PlanItem = { id: nextItemId(plan, taken), text: item.text, done: false };
  if (item.agent !== undefined) added.agent = item.agent;
  return { ...plan, items: [...plan.items.map((i) => ({ ...i })), added] };
}

export function findItem(plan: Plan, id: string): PlanItem | undefined {
  return plan.items.find((item) => item.id === id);
}

export function setItemDone(plan: Plan, id: string, done: boolean): Result<Plan> {
  if (!findItem(plan, id)) return fail("upstairs/plan.md", `${id} is not in the plan`);
  return ok({
    ...plan,
    items: plan.items.map((item) => (item.id === id ? { ...item, done } : { ...item })),
  });
}

export function newWeek(plan: Plan, today: Date): Plan {
  return {
    ...plan,
    week_start: weekStart(today),
    items: plan.items.filter((item) => !item.done).map((item) => ({ ...item })),
  };
}
