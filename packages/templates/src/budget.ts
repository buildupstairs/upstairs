import { INPUT_STARVED_ROLES, ROLES, type RunKind } from "./roles.ts";

// What each role runs and where, without money: the euro caps of a proposed team come from
// STAGE_CAPS (stage-caps.ts), a table the maintainers' pricing package writes.

function role(id: string) {
  const r = ROLES.find((x) => x.id === id);
  if (!r) throw new Error(`The role "${id}" does not exist.`);
  return r;
}

function runEntries(id: string): [RunKind, number][] {
  return (Object.entries(role(id).runs) as [RunKind, number][]).filter(([, n]) => n > 0);
}

/** The runs a week the role is expected to make. */
export function runsPerWeek(id: string): number {
  return runEntries(id).reduce((sum, [, n]) => sum + n, 0);
}

/** True when the role's work runs in the founder's coding tool, not in the cloud. */
export function runsInCodingTool(id: string): boolean {
  return (role(id).runs.code ?? 0) > 0;
}

/** True when the role defaults to the founder's own AI tool at €0 (decision 715). */
export function runsInOwnToolByDefault(id: string): boolean {
  return (INPUT_STARVED_ROLES as readonly string[]).includes(id);
}

export type PlanAgentCap = {
  id: string;
  capEur: number;
  runs: number;
  where: "coding_tool" | "own_tool" | "cloud";
};

/**
 * A new agent's schedule line from the runs a week its cap pays for (decision D8). An agent that
 * runs in the coding tool or in the founder's own tool keeps a weekday reminder at 09:00. Every line parses with core's
 * parseSchedule.
 */
export function defaultSchedule(
  runsPerWeek: number,
  where: "cloud" | "coding_tool" | "own_tool",
): string {
  if (where === "coding_tool" || where === "own_tool") return "weekdays 09:00";
  if (runsPerWeek <= 1) return "wed 09:00";
  if (runsPerWeek === 2) return "tue,thu 09:00";
  if (runsPerWeek === 3) return "mon,wed,fri 09:00";
  if (runsPerWeek === 4) return "mon,tue,thu,fri 09:00";
  if (runsPerWeek === 5) return "weekdays 09:00";
  if (runsPerWeek <= 10) return "weekdays 09:00, 14:00";
  return "weekdays 09:00, 12:00, 15:00";
}
