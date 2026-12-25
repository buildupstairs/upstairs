import type { Decision } from "../decisions.ts";
import type { DeskCard } from "../desk.ts";
import type { ParkedIdea } from "../parked.ts";
import type { PlanItem } from "../plan.ts";
import type { Run } from "../runs.ts";
import type { SyncRecord } from "./records.ts";

// Whether two numbered records under one number are one record (final review of P7a): every
// field nobody edits later matches. Left out are the fields the Desk or a tool changes later: a
// status, an idea's reason, a plan item's done, a run's minutes, cost and output. A card's or a
// run's text may have grown by a block since, so one text need only begin with the other; a
// decision's, an idea's and a plan item's text must be the same. A decision's `confirmed` is left
// out too: the founder's yes to an old report is set where it stands (decision 793).
// mergeState uses it for a number both sides hold that this machine's base lacks (files shared
// by git, or a first sync; a decision there has its own rule in merge.ts), and the CLI's
// pending round for a record it sent.

const same = (a: unknown, b: unknown): boolean => (a ?? null) === (b ?? null);
const grown = (a: string, b: string): boolean => a.startsWith(b) || b.startsWith(a);

export function sameDecision(a: Decision, b: Decision): boolean {
  return a.date === b.date && a.origin === b.origin && a.source === b.source && a.text === b.text;
}

export function sameIdea(a: ParkedIdea, b: ParkedIdea): boolean {
  return (
    a.date === b.date && a.plan_week === b.plan_week && same(a.agent, b.agent) && a.text === b.text
  );
}

export function sameCard(a: DeskCard, b: DeskCard): boolean {
  return (
    a.kind === b.kind &&
    a.date === b.date &&
    a.source === b.source &&
    same(a.agent, b.agent) &&
    same(a.plan_item, b.plan_item) &&
    a.title === b.title &&
    grown(a.text, b.text)
  );
}

export function sameRun(a: Run, b: Run): boolean {
  return (
    a.date === b.date &&
    a.task === b.task &&
    a.source === b.source &&
    same(a.agent, b.agent) &&
    same(a.plan_item, b.plan_item) &&
    grown(a.text, b.text)
  );
}

/** Plan items of one week: the text. */
export function samePlanItem(a: PlanItem, b: PlanItem): boolean {
  return a.text === b.text;
}

/** Whether two records are one numbered record; false for other kinds and for two kinds. */
export function sameIdentity(a: SyncRecord, b: SyncRecord): boolean {
  if (a.kind === "decision" && b.kind === "decision") return sameDecision(a.value, b.value);
  if (a.kind === "idea" && b.kind === "idea") return sameIdea(a.value, b.value);
  if (a.kind === "card" && b.kind === "card") return sameCard(a.value, b.value);
  if (a.kind === "run" && b.kind === "run") return sameRun(a.value, b.value);
  if (a.kind === "plan_item" && b.kind === "plan_item") {
    return a.week_start === b.week_start && samePlanItem(a.value, b.value);
  }
  return false;
}
