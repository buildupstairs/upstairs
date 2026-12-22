import { type Agent, wireAgent } from "../agent.ts";
import type { Company } from "../company.ts";
import type { Decision } from "../decisions.ts";
import type { DeskCard } from "../desk.ts";
import type { MemoryFile } from "../memory.ts";
import type { ParkedIdea } from "../parked.ts";
import { type Plan, type PlanItem, wireItem } from "../plan.ts";
import type { Run } from "../runs.ts";

/**
 * One company as sync sees it, on either side: the files of `upstairs/` or the
 * database's rows read back as files. Every list is there; a company before
 * the interview has no `company`, and one without a plan no `plan`.
 */
export type SyncedState = {
  company?: Company;
  plan?: Plan;
  agents: Agent[];
  memory: MemoryFile[];
  decisions: Decision[];
  parked: ParkedIdea[];
  desk: DeskCard[];
  runs: Run[];
};

/** The plan without its items, each a record of its own, and without its file's unknown keys. */
export type PlanHeader = Omit<Plan, "items" | "unknown">;

/**
 * One record of a state, by its identity. The key names the file and the
 * entry (`decisions.md D4`), and the conflict log uses it as the record's name.
 * The plan and its items are keyed by their week too (`plan.md 2026-11-16 P2`):
 * each week is a plan of its own, and a new week never changes an older one.
 */
export type SyncRecord =
  | { kind: "company"; key: string; value: Company }
  | { kind: "plan"; key: string; value: PlanHeader }
  | { kind: "plan_item"; key: string; week_start: string; value: PlanItem }
  | { kind: "agent"; key: string; value: Agent }
  | { kind: "memory"; key: string; value: MemoryFile }
  | { kind: "decision"; key: string; value: Decision }
  | { kind: "idea"; key: string; value: ParkedIdea }
  | { kind: "card"; key: string; value: DeskCard }
  | { kind: "run"; key: string; value: Run };

export type RecordKind = SyncRecord["kind"];

/** One record that differs: `before` absent is an addition, `after` absent a removal. */
export type RecordChange = { key: string; before?: SyncRecord; after?: SyncRecord };

export const COMPANY_KEY = "company.md";
/** The plan's file; its records add the week, and an item its id. */
export const PLAN_KEY = "plan.md";

/** The key of a record: the file, the plan's week, and the entry's id where the file holds many. */
export const recordKey = {
  plan: (week: string): string => `${PLAN_KEY} ${week}`,
  planItem: (week: string, id: string): string => `${PLAN_KEY} ${week} ${id}`,
  agent: (slug: string): string => `agents/${slug}.md`,
  memory: (slug: string): string => `memory/${slug}.md`,
  decision: (id: string): string => `decisions.md ${id}`,
  idea: (id: string): string => `parked.md ${id}`,
  card: (code: string): string => `desk.md ${code}`,
  run: (id: string): string => `runs.md ${id}`,
} as const;

export function planHeader(plan: Plan): PlanHeader {
  const { items: _items, unknown: _unknown, ...header } = plan;
  return header;
}

/** Every record of a state, in file order: company, plan and items, agents, memory, then the logs. */
export function stateRecords(state: SyncedState): SyncRecord[] {
  const out: SyncRecord[] = [];
  if (state.company) out.push({ kind: "company", key: COMPANY_KEY, value: state.company });
  if (state.plan) {
    const week = state.plan.week_start;
    out.push({ kind: "plan", key: recordKey.plan(week), value: planHeader(state.plan) });
    for (const item of state.plan.items) {
      out.push({
        kind: "plan_item",
        key: recordKey.planItem(week, item.id),
        week_start: week,
        // The database's fields only: `tool` and unknown keys stay in the file (mergePlan).
        value: wireItem(item),
      });
    }
  }
  for (const a of state.agents)
    out.push({ kind: "agent", key: recordKey.agent(a.slug), value: wireAgent(a) });
  for (const m of state.memory)
    out.push({ kind: "memory", key: recordKey.memory(m.slug), value: m });
  for (const d of state.decisions) {
    out.push({ kind: "decision", key: recordKey.decision(d.id), value: d });
  }
  for (const p of state.parked) out.push({ kind: "idea", key: recordKey.idea(p.id), value: p });
  for (const c of state.desk) out.push({ kind: "card", key: recordKey.card(c.code), value: c });
  for (const r of state.runs) out.push({ kind: "run", key: recordKey.run(r.id), value: r });
  return out;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Whether two JSON-like values are the same: objects by their keys in any
 * order, a key holding `undefined` counting as absent; arrays in order.
 */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((v, i) => sameValue(v, b[i]));
  }
  if (!isObject(a) || !isObject(b)) return false;
  const keys = (o: Record<string, unknown>): string[] =>
    Object.keys(o).filter((k) => o[k] !== undefined);
  const ka = keys(a);
  if (ka.length !== keys(b).length) return false;
  return ka.every((k) => Object.hasOwn(b, k) && sameValue(a[k], b[k]));
}

/** The week of a plan or plan item record, else `undefined`. */
function weekOf(record: SyncRecord): string | undefined {
  if (record.kind === "plan") return record.value.week_start;
  if (record.kind === "plan_item") return record.week_start;
  return undefined;
}

/** A card code's room letter and number: C91 is ["C", 91]. */
function cardOrder(code: string): [string, number] {
  return [code.slice(0, 1), Number(code.slice(1))];
}

/** Puts the card additions in ascending order, in the slots they already hold. */
function orderCardAdditions(changes: RecordChange[]): void {
  const slots: number[] = [];
  const adds: RecordChange[] = [];
  changes.forEach((c, i) => {
    if (c.before === undefined && c.after?.kind === "card") {
      slots.push(i);
      adds.push(c);
    }
  });
  const code = (c: RecordChange): [string, number] =>
    cardOrder(c.after?.kind === "card" ? c.after.value.code : "");
  adds.sort((x, y) => {
    const [lx, nx] = code(x);
    const [ly, ny] = code(y);
    return lx < ly ? -1 : lx > ly ? 1 : nx - ny;
  });
  slots.forEach((slot, i) => {
    changes[slot] = adds[i]!;
  });
}

/**
 * The changes that turn `from` into `to`, record by record: changes and
 * additions in the order of `to`, then removals in the order of `from`. The
 * company is never removed: its row always exists, so a missing or broken
 * company.md is no removal, and the database would refuse one. A plan is
 * never removed, and neither is a plan item that `to` leaves out while its
 * week is older than the week of `to`'s plan, or while `to` has no plan: the
 * state holds one week, so an older week's items drop out of it when the plan
 * moves on (call 233), and a missing plan.md leaves no week to compare with.
 * The database keeps those records and refuses every plan removal. Every
 * other record `to` lacks is a removal.
 *
 * New cards are the one exception to the order of `to`: desk.md lists the
 * newest card first, but `apply_sync` treats a card number below its room's
 * `next_seq` as taken (call 353), and each addition moves `next_seq` up. So the
 * card additions take the slots the additions held, sorted by room letter, then
 * by number ascending, and every other change stays where it was. No other kind
 * has such a counter check in `apply_sync`: `v_number < v_seq` guards cards only,
 * and the other kinds are keyed by identity, so their order does not matter.
 */
export function diffStates(from: SyncedState, to: SyncedState): RecordChange[] {
  const before = new Map(stateRecords(from).map((r) => [r.key, r]));
  const after = stateRecords(to);
  const keys = new Set(after.map((r) => r.key));
  const out: RecordChange[] = [];
  for (const record of after) {
    const old = before.get(record.key);
    if (old === undefined) out.push({ key: record.key, after: record });
    else if (!sameValue(old, record)) out.push({ key: record.key, before: old, after: record });
  }
  orderCardAdditions(out);
  const current = to.plan?.week_start;
  for (const [key, old] of before) {
    if (keys.has(key) || old.kind === "plan" || old.kind === "company") continue;
    const week = weekOf(old);
    if (week !== undefined && (current === undefined || week < current)) continue;
    out.push({ key, before: old });
  }
  return out;
}

/**
 * A state with every list, or `undefined` when a file did not load: sync
 * never merges a side it could not read whole, since a missing list would
 * count as every entry removed.
 */
export function syncedState(state: {
  company?: Company;
  plan?: Plan;
  agents?: Agent[];
  memory?: MemoryFile[];
  decisions?: Decision[];
  parked?: ParkedIdea[];
  desk?: DeskCard[];
  runs?: Run[];
}): SyncedState | undefined {
  const { company, plan, agents, memory, decisions, parked, desk, runs } = state;
  if (!agents || !memory || !decisions || !parked || !desk || !runs) return undefined;
  const out: SyncedState = { agents, memory, decisions, parked, desk, runs };
  if (company) out.company = company;
  if (plan) out.plan = plan;
  return out;
}
