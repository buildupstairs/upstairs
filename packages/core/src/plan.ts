import { z } from "zod";
import { readDocument } from "./document.ts";
import { renderFrontmatter } from "./frontmatter.ts";
import { isRealDate } from "./log.ts";
import { ok, type Result } from "./result.ts";

export const PlanItemSchema = z
  .object({
    id: z.string().regex(/^P[1-9][0-9]*$/, "must look like P1"),
    text: z.string().min(1),
    agent: z.string().optional(),
    done: z.boolean(),
  })
  .strict();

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
 * Format 1 keeps PlanItemSchema, so a folder written before stays strict and the sync wire,
 * which still carries format 1 items only, never meets a field it would drop.
 */
export const PlanItemSchemaV2 = PlanItemSchema.extend({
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
}).strict();

export type PlanItem = {
  id: string;
  text: string;
  agent?: string;
  /** Format 2 only. */
  done_when?: string[];
  /** Format 2 only. */
  mode?: Mode;
  done: boolean;
};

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

const PlanFrontmatter = PlanFields.superRefine(uniqueIds);
const PlanFrontmatterV2 = PlanFields.extend({ items: z.array(PlanItemSchemaV2).default([]) })
  .strict()
  .superRefine(uniqueIds);

/** The whole plan value: the frontmatter parsePlan checks, plus the notes body. */
export const PlanSchema = PlanFields.extend({ notes: z.string() }).strict().superRefine(uniqueIds);

export type Plan = {
  week_start: string;
  small_minutes: number;
  quarter_goal?: string;
  items: PlanItem[];
  notes: string;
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
    items: d.items,
    notes: doc.value.body,
  };
  if (d.quarter_goal !== undefined) plan.quarter_goal = d.quarter_goal;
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
      if (item.done_when !== undefined) out.done_when = item.done_when;
      if (item.mode !== undefined) out.mode = item.mode;
      out.done = item.done;
      return out;
    });
  }
  return renderFrontmatter(data, value.notes);
}
