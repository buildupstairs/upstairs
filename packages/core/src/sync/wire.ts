import { z } from "zod";
import { AgentSchema, ROOMS } from "../agent.ts";
import { CompanySchema, type Company } from "../company.ts";
import { DecisionSchema } from "../decisions.ts";
import { DeskSchema } from "../desk.ts";
import { MemoryFileSchema } from "../memory.ts";
import { ParkedSchema } from "../parked.ts";
import { PlanItemWireSchema, WeekStartSchema } from "../plan.ts";
import { COMPANY_KEY, recordKey, type RecordChange, type SyncRecord } from "./records.ts";
import { SyncedWireStateSchema } from "./state.ts";
import { RunSchema } from "../runs.ts";

// What the CLI and /api/sync send each other (call 350). GET answers the company's state with
// the revision it rests on, each record's own revision, and the numbers the database holds
// that its state does not show. POST takes the file side's changes with the revision they rest
// on, or, once, the upgrade import (call 356), and answers the company's new revision. Both
// sides check what they receive with these schemas: the route its body, the CLI the answer.

const RevisionSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
/** A number a log or a room holds, as the database's bounds allow (call 231). */
const NumberSchema = z.number().int().min(1).max(2_147_483_647);
/** A list of the change kind is longer than any company's: the 2 MB cap ends it first. */
const MAX_CHANGES = 100_000;

const CompanyValue = CompanySchema.strict().transform((c): Company => ({
  ...c,
  stage: c.stage as Company["stage"],
}));
const PlanHeaderValue = z
  .object({
    week_start: WeekStartSchema,
    small_minutes: z.number().int().min(1).max(480),
    quarter_goal: z.string().optional(),
    notes: z.string(),
  })
  .strict();

/** One record of a state, its key checked against its value. */
export const SyncRecordSchema = z
  .discriminatedUnion("kind", [
    z.object({ kind: z.literal("company"), key: z.string(), value: CompanyValue }).strict(),
    z.object({ kind: z.literal("plan"), key: z.string(), value: PlanHeaderValue }).strict(),
    z
      .object({
        kind: z.literal("plan_item"),
        key: z.string(),
        week_start: WeekStartSchema,
        value: PlanItemWireSchema,
      })
      .strict(),
    z.object({ kind: z.literal("agent"), key: z.string(), value: AgentSchema.strict() }).strict(),
    z
      .object({ kind: z.literal("memory"), key: z.string(), value: MemoryFileSchema.strict() })
      .strict(),
    z.object({ kind: z.literal("decision"), key: z.string(), value: DecisionSchema }).strict(),
    z.object({ kind: z.literal("idea"), key: z.string(), value: ParkedSchema }).strict(),
    z.object({ kind: z.literal("card"), key: z.string(), value: DeskSchema }).strict(),
    z.object({ kind: z.literal("run"), key: z.string(), value: RunSchema }).strict(),
  ])
  .superRefine((record, ctx) => {
    if (record.key !== keyOf(record)) {
      ctx.addIssue({ code: "custom", message: "the key does not name the record" });
    }
  });

/** The key a record's value gives it. */
function keyOf(record: z.output<typeof SyncRecordSchema>): string {
  switch (record.kind) {
    case "company":
      return COMPANY_KEY;
    case "plan":
      return recordKey.plan(record.value.week_start);
    case "plan_item":
      return recordKey.planItem(record.week_start, record.value.id);
    case "agent":
      return recordKey.agent(record.value.slug);
    case "memory":
      return recordKey.memory(record.value.slug);
    case "decision":
      return recordKey.decision(record.value.id);
    case "idea":
      return recordKey.idea(record.value.id);
    case "card":
      return recordKey.card(record.value.code);
    case "run":
      return recordKey.run(record.value.id);
  }
}

/** One change: a side or both, each of the change's record. */
export const RecordChangeSchema = z
  .object({
    key: z.string(),
    before: SyncRecordSchema.optional(),
    after: SyncRecordSchema.optional(),
  })
  .strict()
  .superRefine((change, ctx) => {
    const sides = [change.before, change.after].filter((s) => s !== undefined);
    if (sides.length === 0) ctx.addIssue({ code: "custom", message: "the change has no side" });
    for (const side of sides) {
      if (side.key !== change.key) {
        ctx.addIssue({ code: "custom", message: "a side names another record" });
      }
    }
    if (change.before && change.after && change.before.kind !== change.after.kind) {
      ctx.addIssue({ code: "custom", message: "the sides are of two kinds" });
    }
  })
  .transform((change): RecordChange => {
    const out: RecordChange = { key: change.key };
    if (change.before) out.before = change.before as SyncRecord;
    if (change.after) out.after = change.after as SyncRecord;
    return out;
  });

/** The numbers the database holds that its state does not show (mergeState's `held`). */
export const HeldNumbersSchema = z
  .object({
    /** Discarded decisions (call 238). */
    decisions: z.array(NumberSchema).max(MAX_CHANGES),
    /** Each room's next card number. */
    nextSeq: z.partialRecord(z.enum(ROOMS), NumberSchema),
  })
  .strict();

/** GET /api/sync: the company's state, as one snapshot. */
export const SyncPullSchema = z
  .object({
    company_id: z.uuid(),
    revision: RevisionSchema,
    state: SyncedWireStateSchema,
    revisions: z.record(z.string(), RevisionSchema),
    held: HeldNumbersSchema,
  })
  .strict();

export type SyncPull = z.output<typeof SyncPullSchema>;

/** POST /api/sync: the file side's changes on a revision, or the upgrade import. */
export const SyncPushSchema = z.discriminatedUnion("op", [
  z
    .object({
      op: z.literal("sync"),
      revision: RevisionSchema,
      changes: z.array(RecordChangeSchema).min(1).max(MAX_CHANGES),
    })
    .strict(),
  z.object({ op: z.literal("import"), state: SyncedWireStateSchema }).strict(),
]);

export type SyncPush = z.output<typeof SyncPushSchema>;

/** POST's answer: the company's revision after the changes. */
export const SyncPushAnswerSchema = z.object({ revision: RevisionSchema }).strict();

/** POST /api/sync/undo: the card whose synced choice to take back (decision 430). */
export const SyncUndoSchema = z
  .object({
    code: z
      .string()
      .max(16)
      .regex(/^[PGRC][0-9]{2,}$/),
  })
  .strict();

/** The answer: the number of the decision that was taken back. */
export const SyncUndoAnswerSchema = z.object({ decision: z.number().int().min(1) }).strict();

/**
 * The refusals /api/sync answers, as `{ error: <code>, detail? }`, each with one HTTP status
 * (the route's table). A refusal of the database keeps its own code; `detail` is the place it
 * names ("upstairs/decisions.md D4.text"), never a value. The CLI reads each one:
 * `stale_revision` starts the round again, `already_imported` turns the import into a sync,
 * `try_again` is a read that did not settle, `not_open` an account off the alpha allowlist
 * (call 347).
 */
export const SYNC_ERRORS = [
  "unauthorized",
  "not_open",
  "too_many",
  "too_large",
  "json_only",
  "bad_request",
  "stale_revision",
  "already_imported",
  "bound_exceeded",
  "over_cloud_agents",
  "over_credit",
  "bad_change",
  "not_confirmed",
  "decision_append_only",
  "older_week",
  "record_exists",
  "record_missing",
  "try_again",
  "failed",
  // /api/sync/undo (decision 430): each refusal of undo_synced_choice, and a card that is not there.
  "card_not_found",
  "not_undoable",
  "undo_expired",
  "not_latest",
  // /api/sync/settle (decision 795): what settle_decisions and its undo refuse.
  "decision_not_found",
  "decision_changed",
  "not_reported",
  "event_not_found",
] as const;
export type SyncError = (typeof SYNC_ERRORS)[number];

export const SyncErrorSchema = z
  .object({ error: z.enum(SYNC_ERRORS), detail: z.string().max(500).optional() })
  .strict();
