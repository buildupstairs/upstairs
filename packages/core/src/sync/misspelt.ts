import { type Agent, unknownAgentKeys } from "../agent.ts";
import type { Plan } from "../plan.ts";
import type { Issue } from "../result.ts";
import type { SyncedState } from "./records.ts";

// Since 0.1.2 a key upstairs does not know is kept, not refused, so `item:` for `items:` reads as
// a plan with no items, and a sync would delete them on the Desk. A field that was there at the
// last sync and is gone, beside an unknown key that is new, looks like a misspelling: the sync
// stops before it sends anything and names both. A newer version's extra key alone passes.

const PLAN_FIELDS = ["items", "quarter_goal", "small_minutes"] as const;
const ITEM_FIELDS = ["agent"] as const;
const AGENT_FIELDS = ["schedule", "skills", "connections"] as const;

/** Whether a field reads as if the file did not hold it: absent, an empty list or its default. */
const empty = (field: string, value: unknown): boolean =>
  value === undefined ||
  (Array.isArray(value) && value.length === 0) ||
  (field === "small_minutes" && value === 30);

function lost<T extends object>(
  path: string,
  place: string,
  fields: readonly (keyof T & string)[],
  before: T,
  now: T,
  keysOf: (entry: T) => string[],
): Issue[] {
  const known = new Set(keysOf(before));
  const added = keysOf(now).filter((key) => !known.has(key));
  const gone = fields.filter((field) => !empty(field, before[field]) && empty(field, now[field]));
  if (added.length === 0 || gone.length === 0) return [];
  return [
    {
      path,
      message: `${place}${gone.join(", ")} is gone since your last sync, and ${added.join(", ")} is new and unknown to upstairs. Check the spelling. If you meant both, take ${added.join(", ")} out, sync, then put it back`,
    },
  ];
}

const keys = (entry: { unknown?: Record<string, unknown> }): string[] =>
  Object.keys(entry.unknown ?? {});

/** The fields the files seem to have lost to a misspelt key since `base`, the last sync. */
export function misspeltFields(base: SyncedState | null, local: SyncedState): Issue[] {
  if (base === null) return [];
  const issues: Issue[] = [];
  const [was, is] = [base.plan, local.plan];
  if (was !== undefined && is !== undefined && was.week_start === is.week_start) {
    const path = "upstairs/plan.md";
    issues.push(...lost<Plan>(path, "", PLAN_FIELDS, was, is, keys));
    for (const item of is.items) {
      const before = was.items.find((i) => i.id === item.id);
      if (before) issues.push(...lost(path, `${item.id}: `, ITEM_FIELDS, before, item, keys));
    }
  }
  for (const agent of local.agents) {
    const before = base.agents.find((a) => a.slug === agent.slug);
    const path = `upstairs/agents/${agent.slug}.md`;
    if (before)
      issues.push(...lost<Agent>(path, "", AGENT_FIELDS, before, agent, unknownAgentKeys));
  }
  return issues;
}
