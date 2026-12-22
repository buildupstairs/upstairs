import { z } from "zod";
import { readDocument, splitKnown, withUnknown } from "./document.ts";
import { renderFrontmatter } from "./frontmatter.ts";
import { isRealDate } from "./log.ts";
import { ok, type Result } from "./result.ts";

/**
 * The tools a plan item's part can name (plan shares per tool, founder 2026-12-21, option A):
 * the five connection labels, so a later step can give each connected tool its own items.
 */
export const PLAN_TOOLS = Object.freeze([
  "claude",
  "claude-code",
  "codex",
  "chatgpt",
  "other",
] as const);
export type PlanTool = (typeof PLAN_TOOLS)[number];

const ITEM_FIELDS = {
  id: z.string().regex(/^P[1-9][0-9]*$/, "must look like P1"),
  text: z.string().min(1),
  agent: z.string().optional(),
  done: z.boolean(),
};

/** A plan item as the database and the sync wire hold it: no `tool`, no unknown key. */
export const PlanItemWireSchema = z.object(ITEM_FIELDS).strict();

/** Format 2's fields, known to this version: format 1 refuses them (rc Task 2). */
const FORMAT_2_FIELDS = new Set(["done_when", "mode"]);

/**
 * A plan item at format 1, as its file holds it. Its known fields are strict, `tool` one of
 * PLAN_TOOLS, and since 0.1.2 a key this version does not know is kept (parsePlan moves it to
 * `unknown`), so a file a newer upstairs wrote still reads; doctor notes it with a hint to update.
 */
export const PlanItemSchema = z
  .object({ ...ITEM_FIELDS, tool: z.enum(PLAN_TOOLS).optional() })
  .loose()
  .superRefine((item, ctx) => {
    for (const key of Object.keys(item)) {
      if (FORMAT_2_FIELDS.has(key)) {
        ctx.addIssue({ code: "custom", message: `${key} needs plan format 2`, path: [key] });
      }
    }
  });

/** The three modes of a run (C3 2.1): prompt variants of one run, not run machines. */
export const MODES = Object.freeze(["quick", "standard", "flagship"] as const);
export type Mode = (typeof MODES)[number];

/** The most done_when lines a plan item holds, and the longest, in characters. */
export const PLAN_DONE_WHEN_MAX = 5;
export const PLAN_DONE_WHEN_LINE_MAX = 200;

/** The plan format a folder is in (`upstairs/.upstairs-format`, decision 700). */
export type PlanFormat = 1 | 2;

/**
 * A plan item at format 2 (C3 1.1, FX-35): optional `done_when` lines the brief names and the
 * code checks test, and an optional `mode` that beats the skill's and the role's default (C3 2.3).
 * Format 1 keeps PlanItemSchema (known fields strict, unknown keys kept since 0.1.2), and the
 * sync wire carries PlanItemWireSchema alone, the database's fields, so it never meets one.
 */
export const PlanItemSchemaV2 = z
  .object({
    ...ITEM_FIELDS,
    tool: z.enum(PLAN_TOOLS).optional(),
    done_when: z
      .array(
        z
          .string()
          .min(1)
          .max(PLAN_DONE_WHEN_LINE_MAX)
          .refine((line) => !/[\r\n]/.test(line), "must be one line"),
      )
      .max(PLAN_DONE_WHEN_MAX)
      .optional(),
    mode: z.enum(MODES).optional(),
  })
  .loose();

export type PlanItem = {
  id: string;
  text: string;
  agent?: string;
  /** The tool whose part of the plan this is; the file owns it (not in the database). */
  tool?: PlanTool;
  /** Format 2 only. */
  done_when?: string[];
  /** Format 2 only. */
  mode?: Mode;
  done: boolean;
  /**
   * Keys this version does not know, as the file holds them (0.1.2): kept when the file is
   * written again, owned by the file, never sent to the database.
   */
  unknown?: Record<string, unknown>;
};

/** The fields of a plan item that only its file holds: sync takes them off and puts them back. */
export const FILE_ONLY_ITEM_FIELDS = ["tool", "unknown"] as const;

/** A plan item without the fields only its file holds: what the database and the wire carry. */
export function wireItem(item: PlanItem): PlanItem {
  const { tool: _tool, unknown: _unknown, ...rest } = item;
  return rest;
}

/** A plan without its own unknown keys and its items' file-only fields: what the wire carries. */
export function wirePlan(plan: Plan): Plan {
  const { unknown: _unknown, ...rest } = plan;
  return { ...rest, items: plan.items.map(wireItem) };
}

/**
 * The keys this version does not know, for doctor: the plan's own first (no `id`), then each
 * item's by its id.
 */
export function unknownPlanFields(plan: Plan): { id?: string; keys: string[] }[] {
  const own = plan.unknown === undefined ? [] : [{ keys: Object.keys(plan.unknown) }];
  const items = plan.items.flatMap((item) =>
    item.unknown === undefined ? [] : [{ id: item.id, keys: Object.keys(item.unknown) }],
  );
  return [...own, ...items];
}

const KNOWN_ITEM_KEYS = new Set([...Object.keys(ITEM_FIELDS), "tool", "done_when", "mode"]);

/** An item as the schema read it, its unknown keys moved to `unknown`. */
function itemFrom(read: Record<string, unknown>): PlanItem {
  const { known, unknown } = splitKnown(read, KNOWN_ITEM_KEYS);
  const item = known as PlanItem;
  return Object.keys(unknown).length === 0 ? item : { ...item, unknown };
}

/** A Monday date like 2026-11-09: a plan's week_start and a parked idea's plan_week. */
export const WeekStartSchema = z.string().superRefine((value, ctx) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    ctx.addIssue({ code: "custom", message: "must be a date like 2026-11-09" });
  } else if (!isRealDate(value)) {
    ctx.addIssue({ code: "custom", message: `${value} is not a date` });
  } else if (new Date(`${value}T00:00:00Z`).getUTCDay() !== 1) {
    ctx.addIssue({ code: "custom", message: `${value} is not a Monday` });
  }
});

const PlanFields = z
  .object({
    week_start: WeekStartSchema,
    small_minutes: z.number().int().min(1).max(480).default(30),
    quarter_goal: z.string().optional(),
    items: z.array(PlanItemSchema).default([]),
  })
  .strict();

function uniqueIds(plan: { items: PlanItem[] }, ctx: z.RefinementCtx): void {
  const seen = new Set<string>();
  for (const item of plan.items) {
    if (seen.has(item.id)) {
      ctx.addIssue({ code: "custom", path: ["items"], message: `${item.id} is used twice` });
      return;
    }
    seen.add(item.id);
  }
}

// The file's frontmatter: known fields strict, and since 0.1.2 a key this version does not know is
// kept (parsePlan moves it to `unknown`).
const PlanFrontmatter = PlanFields.loose().superRefine(uniqueIds);
const PlanFrontmatterV2 = PlanFields.extend({ items: z.array(PlanItemSchemaV2).default([]) })
  .loose()
  .superRefine(uniqueIds);
const KNOWN_PLAN_KEYS = new Set(Object.keys(PlanFields.shape));

/** The whole plan value as parsePlan gives it: the known fields, the notes body and `unknown`. */
export const PlanSchema = PlanFields.extend({
  notes: z.string(),
  unknown: z.record(z.string(), z.unknown()).optional(),
})
  .strict()
  .superRefine(uniqueIds);

/**
 * A plan as the sync wire carries it (the pull and the upgrade import): the database's fields
 * only and strict, its items' too, so `tool` and unknown keys never cross the wire.
 */
export const PlanWireSchema = PlanFields.extend({
  items: z.array(PlanItemWireSchema).default([]),
  notes: z.string(),
})
  .strict()
  .superRefine(uniqueIds);

export type Plan = {
  week_start: string;
  small_minutes: number;
  quarter_goal?: string;
  items: PlanItem[];
  notes: string;
  /** The plan's own keys this version does not know, as for an item (0.1.2). */
  unknown?: Record<string, unknown>;
};

/** Reads `plan.md`; at format 2 its items may carry `done_when` and `mode`. */
export function parsePlan(text: string, path: string, format: PlanFormat = 1): Result<Plan> {
  const doc =
    format === 2
      ? readDocument(text, path, PlanFrontmatterV2)
      : readDocument(text, path, PlanFrontmatter);
  if (!doc.ok) return doc;
  const d = doc.value.data;
  const plan: Plan = {
    week_start: d.week_start,
    small_minutes: d.small_minutes,
    items: d.items.map((item) => itemFrom(item as Record<string, unknown>)),
    notes: doc.value.body,
  };
  if (d.quarter_goal !== undefined) plan.quarter_goal = d.quarter_goal;
  const { unknown } = splitKnown(d, KNOWN_PLAN_KEYS);
  if (Object.keys(unknown).length > 0) plan.unknown = unknown;
  return ok(plan);
}

export function renderPlan(value: Plan): string {
  const data: Record<string, unknown> = { week_start: value.week_start };
  if (value.small_minutes !== 30) data.small_minutes = value.small_minutes;
  if (value.quarter_goal !== undefined) data.quarter_goal = value.quarter_goal;
  if (value.items.length > 0) {
    data.items = value.items.map((item) => {
      const out: Record<string, unknown> = { id: item.id, text: item.text };
      if (item.agent !== undefined) out.agent = item.agent;
      if (item.tool !== undefined) out.tool = item.tool;
      if (item.done_when !== undefined) out.done_when = item.done_when;
      if (item.mode !== undefined) out.mode = item.mode;
      out.done = item.done;
      // Keys this version does not know stay, after the known ones (0.1.2).
      return withUnknown(out, item.unknown);
    });
  }
  return renderFrontmatter(withUnknown(data, value.unknown), value.notes);
}
