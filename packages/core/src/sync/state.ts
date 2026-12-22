import { z } from "zod";
import { AgentFileSchema, AgentSchema, wireAgent } from "../agent.ts";
import { CompanySchema, type Company } from "../company.ts";
import { DecisionSchema } from "../decisions.ts";
import { DeskSchema } from "../desk.ts";
import { MemoryFileSchema } from "../memory.ts";
import { ParkedSchema } from "../parked.ts";
import { PlanSchema, PlanWireSchema, wirePlan } from "../plan.ts";
import { fail, issuesFromZod, ok, type Result } from "../result.ts";
import { RunSchema } from "../runs.ts";
import { stateRecords, type SyncedState } from "./records.ts";

// The sync state of one machine (call 355): `.upstairs/` at the project root,
// git-ignored, never inside `upstairs/`. `sync.json` names the server, the
// company and the revision of the last sync; `base.json` holds the state of
// that sync, the base of the next merge. Neither ever holds a token: the CLI
// keeps its token outside the project (call 349).

export const SYNC_DIR = ".upstairs";
export const SYNC_FILE = "sync.json";
export const BASE_FILE = "base.json";

const SYNC_PATH = `${SYNC_DIR}/${SYNC_FILE}`;
const BASE_PATH = `${SYNC_DIR}/${BASE_FILE}`;

/** A server origin like https://buildupstairs.com: a scheme, a host, a port at most. */
const OriginSchema = z.url({ protocol: /^https?$/ }).refine((value) => {
  try {
    return new URL(value).origin === value;
  } catch {
    return false;
  }
}, "must be an origin like https://buildupstairs.com, without a path");

const RevisionSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

export const SyncFileSchema = z
  .object({
    version: z.literal(1),
    origin: OriginSchema,
    company_id: z.uuid(),
    /** The company's `sync_revision` the last sync rests on. */
    revision: RevisionSchema,
    synced_at: z.iso.datetime(),
    /** The notes the last sync wrote to upstairs/sync-conflicts.md, for `upstairs status`. */
    notes: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  })
  .strict();

export type SyncFile = z.output<typeof SyncFileSchema>;

/** A synced state as JSON, its plan and agents checked by the given schemas; each key once. */
const stateSchema = (
  plan: typeof PlanSchema | typeof PlanWireSchema,
  agent: typeof AgentFileSchema | typeof AgentSchema,
) =>
  z
    .object({
      company: CompanySchema.strict()
        .transform((c): Company => ({ ...c, stage: c.stage as Company["stage"] }))
        .optional(),
      plan: plan.optional(),
      agents: z.array(agent.strict()),
      memory: z.array(MemoryFileSchema.strict()),
      decisions: z.array(DecisionSchema),
      parked: z.array(ParkedSchema),
      desk: z.array(DeskSchema),
      runs: z.array(RunSchema),
    })
    .strict()
    .superRefine((state, ctx) => {
      const seen = new Set<string>();
      for (const record of stateRecords(state)) {
        if (seen.has(record.key)) {
          ctx.addIssue({ code: "custom", message: `${record.key} is there twice` });
          return;
        }
        seen.add(record.key);
      }
    });

/**
 * A synced state as this machine keeps it (the base and a pending sync): every record checked
 * as its file would be, so the plan, its items (with `tool`) and the agents keep unknown keys.
 */
export const SyncedStateSchema = stateSchema(PlanSchema, AgentFileSchema);

/**
 * A synced state on the wire (the pull and the upgrade import): the plan, its items and the
 * agents carry the database's fields only, strictly (plan shares per tool, 0.1.2).
 */
export const SyncedWireStateSchema = stateSchema(PlanWireSchema, AgentSchema);

/** A state as the wire carries it: without what only the files hold. */
export function wireState(state: SyncedState): SyncedState {
  const out: SyncedState = { ...state, agents: state.agents.map(wireAgent) };
  if (state.plan !== undefined) out.plan = wirePlan(state.plan);
  return out;
}

const BaseCopySchema = z
  .object({ version: z.literal(1), revision: RevisionSchema, state: SyncedStateSchema })
  .strict();

/** The base of the next merge: the state of the last sync, at its revision. */
export type BaseCopy = { revision: number; state: SyncedState };

function readJson<T>(text: string, path: string, schema: z.ZodType<T>): Result<T> {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return fail(path, "is not valid JSON");
  }
  const checked = schema.safeParse(data);
  if (!checked.success) return { ok: false, issues: issuesFromZod(path, checked.error) };
  return ok(checked.data);
}

export function parseSyncFile(text: string): Result<SyncFile> {
  return readJson(text, SYNC_PATH, SyncFileSchema);
}

export function renderSyncFile(value: SyncFile): string {
  return `${JSON.stringify(SyncFileSchema.parse(value), null, 2)}\n`;
}

export function parseBaseCopy(text: string): Result<BaseCopy> {
  const read = readJson(text, BASE_PATH, BaseCopySchema);
  if (!read.ok) return read;
  return ok({ revision: read.value.revision, state: read.value.state });
}

export function renderBaseCopy(value: BaseCopy): string {
  const data = { version: 1, revision: value.revision, state: value.state };
  BaseCopySchema.parse(data);
  return `${JSON.stringify(data)}\n`;
}
