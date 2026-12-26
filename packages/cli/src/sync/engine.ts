import { readFile, rm, unlink } from "node:fs/promises";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import {
  appendConflicts,
  BASE_FILE,
  boundIssues,
  diffStates,
  FILE_ONLY_ITEM_FIELDS,
  CONFLICTS_FILE,
  FOLDER,
  loadFolder,
  localDate,
  mergeState,
  misspeltFields,
  MISSING_FILE,
  NOTE,
  parseBaseCopy,
  parseSyncFile,
  renderAgent,
  renderBaseCopy,
  renderCompany,
  renderDecisions,
  renderDesk,
  renderMemory,
  renderParked,
  renderPlan,
  renderRuns,
  renderSyncFile,
  sameValue,
  stateRecords,
  SYNC_DIR,
  SYNC_FILE,
  syncedState,
  writeFolderFile,
  type BoundIssue,
  type ConflictEntry,
  type HeldNumbers,
  type Issue,
  type PlanItem,
  type RecordChange,
  type SyncedState,
  type SyncPull,
  wireItem,
  wireState,
} from "@upstairs/core";
import { FolderStore, StoreError, type HeldLock } from "@upstairs/core/mcp";
import { ignoreSyncState } from "../commands/setup.ts";
import {
  readCredentials,
  serverOrigin,
  signIns,
  type Credential,
  type CredentialsRead,
} from "../credentials.ts";
import { copy } from "../copy.ts";
import type { Io } from "../io.ts";
import { hasCode, kindOf } from "../skills.ts";
import {
  namingTool,
  pullState,
  pushChanges,
  pushImport,
  SYNC_TIMEOUT_MS,
  type Reply,
} from "./client.ts";
import {
  readStateFile,
  StateFolderLinked,
  stateFolderSafe,
  stateText,
  writeSyncFile,
} from "./state-files.ts";
import { folderOwner, ownSignIn, sameName } from "./bound.ts";
import {
  goneEntries,
  knownState,
  parsePending,
  PENDING_FILE,
  pendingTaken,
  renderPending,
  type Pending,
  type PendingDone,
} from "./pending.ts";

// One sync of a project's upstairs/ with the company in the database (Task A5, calls 350 to
// 356), for `npx upstairs sync` and `upstairs mcp`. A round: GET the company's state, then,
// holding the folder's lock, read the files and `.upstairs/`, merge base, files and database
// with core's mergeState, POST the file side's changes on the revision the state rests on,
// write the merged files and the conflict notes, and save the new base. Nothing is written
// before the server took the changes, so a failed round leaves files and base as they were. A
// stale_revision or a read that did not settle starts the round again, at most three times.
//
// The GET runs before the lock: the revision protects against a Desk change in between, and a
// slow or absent network on the GET holds no lock. The POST runs under the lock, so the files
// the merge read are the files it writes back; it can hold the lock up to SYNC_TIMEOUT_MS, so
// `upstairs mcp`'s store waits SYNC_LOCK_WAIT_MS for it and a tool call never answers busy over
// a sync (call 358). A pause longer than the stale age (a laptop that slept) can still let a
// waiter take the lock, so right before it writes, the round confirms the lock is its own and
// freshens it. A round that lost its lock writes nothing. When it had sent nothing, the next
// round starts over. When the server took its changes, the next round must not merge from the
// old base again (it would renumber and send a change twice, and lose the note of a conflict the
// files won): it finishes the lost round instead, without the network. It rebases on that
// round's merged state whatever the files gained since (the other writer's change), writes the
// files, the lost round's notes and the base that round got back (see Carry). A try_again waits the server's retry-after, at most 5 seconds, outside the
// lock; a stale round starts again at once. The sync reads and writes
// only upstairs/ and .upstairs/; never .agents/skills/, .claude/skills/ or .claude/agents/
// (call 351). The caller runs team apply's generators when `generatedStale` says so.
//
// The first sync of a company whose tables are empty is the upgrade import (call 356): the
// database's bounds first, then the whole state once.
//
// Two companies can share one computer, one signed in after the other. So before anything else a
// round checks that the folder is the pulled company's: by the company of its last sync
// (bound.ts), or, for a folder that never synced, by the name in company.md, which must be the
// Desk's own. With several sign-ins, a folder that never synced asks each Desk for its name
// first (deskFor). A folder of another company is not sent or written. A sync that runs by itself (`upstairs mcp`, after
// a write) never connects a folder that never synced: that is `npx upstairs sync`'s alone.
//
// An answer can also never arrive: the request timed out after the server committed, or the
// process stopped between the POST and the writes. So before its POST or import a round writes
// its carry to .upstairs/pending.json (pending.ts), and drops it once the answer is handled: the
// round wrote, or the server refused. A round with no answer keeps it. The next sync reads it
// under the lock after its GET and finishes it first when the server holds what it sent, or
// drops it when the server does not, and the normal round sends the changes.

// For `upstairs mcp`'s sync, which reaches the client only through this engine.
export { namingTool };

export const SYNC_ROUNDS = 3;
/** How long a sync waits for a tool call that holds the folder's lock. */
const LOCK_WAIT_MS = 10_000;
/** How long a write tool waits for the lock while sync is on: longer than a sync's request. */
export const SYNC_LOCK_WAIT_MS = SYNC_TIMEOUT_MS + 2_000;
/** The longest wait before the round after a try_again, whatever retry-after says. */
const MAX_RETRY_WAIT_MS = 5_000;

const COMPANY_PATH = `${FOLDER}/company.md`;
const PLAN_PATH = `${FOLDER}/plan.md`;

export type SyncOutcome =
  | { kind: "imported"; company: string | undefined }
  | { kind: "synced"; sent: number; received: number; notes: number; generatedStale: boolean }
  | { kind: "bad_url" }
  | { kind: "credentials"; read: Extract<CredentialsRead, { ok: false }> }
  | { kind: "signed_out"; host: string }
  | { kind: "no_folder" }
  | { kind: "not_a_folder" }
  // .upstairs/ is a link or not a folder: nothing is read from it or written through it.
  | { kind: "state_linked" }
  | { kind: "no_company" }
  // The folder was synced with another company than this device is signed in to (`desk`: its name).
  | { kind: "other_company"; desk: string | undefined }
  // The folder was synced with another server, `from`, and this device has no sign-in for it here.
  | { kind: "other_server"; from: string; host: string }
  // `.upstairs/` holds a sync's state, but not which company it is with.
  | { kind: "owner_unknown" }
  // A folder that was never synced, whose company.md names another company than the Desk.
  | { kind: "other_name"; file: string; desk: string }
  // A folder that was never synced and names no company, or a Desk that names none.
  | { kind: "no_name"; missing: "file" | "desk" }
  // Several sign-ins could be this new folder's.
  | { kind: "which_company"; count: number }
  // A sync that runs by itself met a folder that was never synced.
  | { kind: "never_synced" }
  // `unwritten` is set when the server took the round's changes before a file broke: the
  // conflict notes the files did not get.
  | { kind: "issues"; issues: Issue[]; unwritten?: number }
  | { kind: "bounds"; issues: BoundIssue[] }
  | { kind: "offline"; host: string }
  | { kind: "unauthorized"; host: string }
  | { kind: "not_open" }
  | { kind: "stale" }
  // `taken`: the server took the round, so the line says the Desk has it (final review, item 4).
  | { kind: "lost"; unwritten: number; taken: boolean }
  // An earlier sync's round this sync finished and wrote, then the rest of it failed (item 5).
  | { kind: "partial"; done: Done; failure: SyncOutcome }
  | { kind: "try_again"; waitMs: number }
  | { kind: "too_many" }
  | { kind: "too_large" }
  | { kind: "refused"; code: string; detail: string | undefined }
  | { kind: "status"; host: string; status: number }
  | { kind: "bad_answer"; host: string }
  | { kind: "busy" };

/** A sync that went through. */
export type Done = Extract<SyncOutcome, { kind: "imported" | "synced" }>;

/** The outcomes that mean the sync went through. */
export function synced(outcome: SyncOutcome): outcome is Done {
  return outcome.kind === "imported" || outcome.kind === "synced";
}

/** What a failed request means for this sync; `again` starts the round again. */
function failed(reply: Exclude<Reply<unknown>, { ok: true }>, host: string): SyncOutcome {
  switch (reply.kind) {
    case "offline":
      return { kind: "offline", host };
    case "bad_answer":
      return { kind: "bad_answer", host };
    case "status":
      return { kind: "status", host, status: reply.status };
    case "refused":
      switch (reply.error) {
        case "unauthorized":
          return { kind: "unauthorized", host };
        case "not_open":
          return { kind: "not_open" };
        case "too_many":
          return { kind: "too_many" };
        case "too_large":
          return { kind: "too_large" };
        case "stale_revision":
          return { kind: "stale" };
        case "try_again":
          return {
            kind: "try_again",
            // No retry-after waits the longest wait.
            waitMs:
              reply.retryAfter === undefined
                ? MAX_RETRY_WAIT_MS
                : Math.min(reply.retryAfter * 1_000, MAX_RETRY_WAIT_MS),
          };
        case "json_only":
        case "bad_request":
        case "failed":
          return { kind: "bad_answer", host };
        default:
          return { kind: "refused", code: reply.error, detail: reply.detail };
      }
  }
}

/** Whether the outcome starts the round again. */
const again = (outcome: SyncOutcome): boolean =>
  outcome.kind === "stale" || outcome.kind === "try_again" || outcome.kind === "lost";

// ---------- the files ----------

type Local = {
  state: SyncedState;
  brokenCompany: string | undefined;
  /** Why company.md does not read; empty when it reads or is missing. */
  companyIssues: Issue[];
};

async function readOptional(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (hasCode(error, "ENOENT")) return undefined;
    throw error;
  }
}

/**
 * The files as a state, or the issues that stop the sync. A missing or broken company.md and a
 * missing plan.md are no issue: the database keeps its own, and the file is written back (A3's
 * review). Any other file that does not load stops the sync, since a list without it would
 * count as its entries removed.
 */
async function readLocal(root: string): Promise<Local | { issues: Issue[] }> {
  const { folder, issues } = await loadFolder(root);
  const blocking = issues.filter(
    (i) => i.path !== COMPANY_PATH && !(i.path === PLAN_PATH && i.message === MISSING_FILE),
  );
  if (blocking.length > 0) return { issues: blocking };
  const state = syncedState(folder);
  if (state === undefined) throw new Error("loadFolder returned an incomplete folder");
  const companyIssues = issues.filter((i) => i.path === COMPANY_PATH && i.message !== MISSING_FILE);
  return {
    state,
    brokenCompany:
      companyIssues.length > 0 ? await readOptional(join(root, COMPANY_PATH)) : undefined,
    companyIssues,
  };
}

/** The file of `upstairs/` a record lives in. */
function fileOf(key: string): string {
  if (key.startsWith("agents/") || key.startsWith("memory/")) return key;
  return key.split(" ")[0] ?? key;
}

/**
 * Whether the generated files (AGENTS.md, the subagents) are built from the record's file: the
 * company, the plan, the team and the decisions. A change either way makes them old: the Desk's,
 * and one a tool or the founder made in the files.
 */
function isGeneratedFrom(key: string): boolean {
  const file = fileOf(key);
  return (
    file === "company.md" ||
    file === "plan.md" ||
    file === "decisions.md" ||
    file.startsWith("agents/")
  );
}

/**
 * Whether the change is one of a closed decision card: the generated files show its question
 * with the decision it was answered with (`questionOf`). No other card is in them.
 */
function isAnsweredCard({ before, after }: RecordChange): boolean {
  return [before, after].some(
    (r) => r?.kind === "card" && r.value.kind === "decision" && r.value.status === "done",
  );
}

/** Writes `text` to the file unless it holds it already (decision 135). */
async function writeIfChanged(root: string, rel: string, text: string): Promise<void> {
  if ((await readOptional(join(root, FOLDER, rel))) === text) return;
  await writeFolderFile(root, rel, text);
}

/** Deletes an agent or memory file the merged state no longer holds. */
async function removeFile(root: string, rel: string): Promise<void> {
  const path = join(root, FOLDER, rel);
  if ((await kindOf(path)) !== "file") return;
  await unlink(path);
}

/**
 * Writes each file a change of `toFiles` touches, whole, from the merged state: plan.md from the
 * state's plan, so an older week's items leave the file (A1's review), each log from its list.
 * company.md and plan.md are never deleted.
 */
async function writeFiles(
  root: string,
  state: SyncedState,
  toFiles: RecordChange[],
): Promise<void> {
  const files = [...new Set(toFiles.map((c) => fileOf(c.key)))];
  for (const rel of files) {
    if (rel === "company.md") {
      if (state.company) await writeIfChanged(root, rel, renderCompany(state.company));
    } else if (rel === "plan.md") {
      if (state.plan) await writeIfChanged(root, rel, renderPlan(state.plan));
    } else if (rel === "decisions.md") {
      await writeIfChanged(root, rel, renderDecisions(state.decisions));
    } else if (rel === "parked.md") {
      await writeIfChanged(root, rel, renderParked(state.parked));
    } else if (rel === "desk.md") {
      await writeIfChanged(root, rel, renderDesk(state.desk));
    } else if (rel === "runs.md") {
      await writeIfChanged(root, rel, renderRuns(state.runs));
    } else if (rel.startsWith("agents/")) {
      const agent = state.agents.find((a) => `agents/${a.slug}.md` === rel);
      if (agent) await writeIfChanged(root, rel, renderAgent(agent));
      else await removeFile(root, rel);
    } else if (rel.startsWith("memory/")) {
      const topic = state.memory.find((m) => `memory/${m.slug}.md` === rel);
      if (topic) await writeIfChanged(root, rel, renderMemory(topic));
      else await removeFile(root, rel);
    }
  }
}

async function appendNotes(root: string, entries: ConflictEntry[]): Promise<void> {
  if (entries.length === 0) return;
  const existing = await readOptional(join(root, FOLDER, CONFLICTS_FILE));
  await writeFolderFile(root, CONFLICTS_FILE, appendConflicts(existing, entries));
}

// ---------- .upstairs/ ----------

/** The base of the last sync with this server and company, or null. */
async function readBase(
  root: string,
  origin: string,
  companyId: string,
): Promise<SyncedState | null> {
  const syncText = await stateText(root, SYNC_FILE);
  const baseText = await stateText(root, BASE_FILE);
  if (syncText === undefined || baseText === undefined) return null;
  const file = parseSyncFile(syncText);
  if (!file.ok || file.value.origin !== origin || file.value.company_id !== companyId) return null;
  const base = parseBaseCopy(baseText);
  return base.ok ? base.value.state : null;
}

/** The revision of the last sync's base in this folder, or undefined without one. */
async function baseRevision(root: string): Promise<number | undefined> {
  const text = await stateText(root, SYNC_FILE);
  const file = text === undefined ? undefined : parseSyncFile(text);
  return file?.ok ? file.value.revision : undefined;
}

async function saveBase(
  root: string,
  io: Io,
  pull: { origin: string; companyId: string },
  revision: number,
  state: SyncedState,
  notes: number,
): Promise<void> {
  // The git-ignore line first, so no write into .upstairs/ comes before it.
  await ignoreSyncState(root);
  // A base that holds the same state at the same revision stays as it is, its key order too.
  const old = await stateText(root, BASE_FILE);
  const read = old === undefined ? undefined : parseBaseCopy(old);
  const same = read?.ok && read.value.revision === revision && sameValue(read.value.state, state);
  if (!same) await writeSyncFile(root, BASE_FILE, renderBaseCopy({ revision, state }));
  await writeSyncFile(
    root,
    SYNC_FILE,
    renderSyncFile({
      version: 1,
      origin: pull.origin,
      company_id: pull.companyId,
      revision,
      synced_at: io.now().toISOString(),
      notes,
    }),
  );
}

// ---------- the pending round ----------

/**
 * The route's refusals that come before apply_sync commits (the web app's sync route): the
 * token, the limit, the body, the plan, a stale revision, an import done already, a read that
 * did not settle, and the data layer's own refusals (422). `failed` (500) and any code this
 * CLI does not know may come after a commit, so they keep the pending round for the next sync.
 */
const BEFORE_COMMIT: ReadonlySet<string> = new Set([
  "stale_revision",
  "already_imported",
  "unauthorized",
  "not_open",
  "too_many",
  "too_large",
  "bad_request",
  "json_only",
  "try_again",
  "bound_exceeded",
  "over_cloud_agents",
  "over_credit",
  "bad_change",
  "not_confirmed",
  "decision_append_only",
  "older_week",
  "record_exists",
  "record_missing",
]);

/** Whether a failed answer says the server took nothing. */
function beforeCommit(reply: Exclude<Reply<unknown>, { ok: true }>): boolean {
  return reply.kind === "refused" && BEFORE_COMMIT.has(reply.error);
}

/** Writes the round's pending file before its POST, and returns its id. */
async function writePending(
  root: string,
  pending: Omit<Pending, "id" | "version">,
): Promise<string> {
  const id = randomBytes(8).toString("hex");
  // The git-ignore line first, as for the base: the file holds the company's state.
  await ignoreSyncState(root);
  await writeSyncFile(root, PENDING_FILE, renderPending({ version: 1, id, ...pending }));
  return id;
}

type PendingRead = { kind: "none" } | { kind: "bad" } | { kind: "ok"; pending: Pending };

async function readPending(root: string): Promise<PendingRead> {
  const text = await readStateFile(root, PENDING_FILE);
  if (text === undefined) return { kind: "none" };
  // A link in its place is no pending round: it goes, unread.
  if (text === "not_a_file") return { kind: "bad" };
  const pending = parsePending(text);
  return pending === null ? { kind: "bad" } : { kind: "ok", pending };
}

/** Deletes the pending file; with `id`, only the round's own. Never through a linked .upstairs. */
async function dropPending(root: string, id?: string): Promise<void> {
  if (!(await stateFolderSafe(root))) throw new StateFolderLinked();
  if (id !== undefined) {
    const read = await readPending(root);
    if (read.kind !== "ok" || read.pending.id !== id) return;
  }
  await rm(join(root, SYNC_DIR, PENDING_FILE), { force: true });
}

/** Whether the pending file is still the round's own: no other sync finished it meanwhile. */
async function pendingIs(root: string, id: string): Promise<boolean> {
  const read = await readPending(root);
  return read.kind === "ok" && read.pending.id === id;
}

// ---------- a round ----------

/**
 * A round the server took (its POST or import answered) that lost the folder's lock before it
 * wrote: what the next round needs to finish it without the network. `read` is the files as the
 * round read them, `state` and `revision` what the server holds after it, `held` the numbers it
 * holds, `entries` the conflict notes the round would have written.
 */
type Carry = {
  /** The id of the round's .upstairs/pending.json. */
  pendingId: string;
  companyId: string;
  read: SyncedState;
  state: SyncedState;
  /** What the server is known to hold, where that is not all of `state`: the new base. */
  known?: SyncedState;
  revision: number;
  held: HeldNumbers;
  entries: ConflictEntry[];
  done: PendingDone;
};

/** What a round came to: an outcome, or a round to finish. */
type RoundEnd = SyncOutcome | { kind: "carry"; carry: Carry };

type Round = {
  root: string;
  io: Io;
  origin: string;
  token: string;
  host: string;
  pull: SyncPull;
  lock: HeldLock;
  /** The folder names the pulled company: it synced with it before. */
  bound: boolean;
};

/** The company's tables hold nothing of the files yet. */
function isEmpty(state: SyncedState): boolean {
  return state.company === undefined && stateRecords(state).length === 0;
}

/** One round under the folder's lock. */
async function round(r: Round): Promise<RoundEnd> {
  const { root, io, origin, token, host, pull, lock, bound } = r;
  if (!(await stateFolderSafe(root))) return { kind: "state_linked" };
  const local = await readLocal(root);
  if ("issues" in local) return { kind: "issues", issues: local.issues };
  const bounds = boundIssues(local.state);
  const ids = { origin, companyId: pull.company_id };

  if (isEmpty(pull.state)) {
    if (local.state.company === undefined) return { kind: "no_company" };
    if (bounds.length > 0) return { kind: "bounds", issues: bounds };
    const done = { kind: "imported", company: local.state.company.name } as const;
    const pendingId = await writePending(root, {
      origin,
      company_id: pull.company_id,
      rests_on: pull.revision,
      op: "import",
      sent: [],
      read: local.state,
      state: local.state,
      held: pull.held,
      entries: [],
      done,
    });
    // The database's fields only: a plan item's tool and unknown keys stay in the files.
    const imported = await pushImport(io, origin, token, wireState(local.state));
    if (!imported.ok) {
      // The server's own refusal took nothing; no answer may have, and the file stays.
      if (beforeCommit(imported)) await dropPending(root, pendingId);
      const outcome = failed(imported, host);
      // Another device imported first: the next round syncs with what it imported.
      return outcome.kind === "refused" && outcome.code === "already_imported"
        ? { kind: "stale" }
        : outcome;
    }
    if (!(await lock.confirm())) {
      const carry: Carry = {
        pendingId,
        companyId: pull.company_id,
        read: local.state,
        state: local.state,
        revision: imported.data,
        held: pull.held,
        entries: [],
        done,
      };
      return { kind: "carry", carry };
    }
    await saveBase(root, io, ids, imported.data, local.state, 0);
    await dropPending(root, pendingId);
    return done;
  }
  if (!bound) {
    // A company.md that does not read cannot say whose folder this is.
    if (local.companyIssues.length > 0) return { kind: "issues", issues: local.companyIssues };
    // A folder with nothing in it yet has nothing to mix: it receives the Desk's files.
    if (local.state.company !== undefined || stateRecords(local.state).length > 0) {
      const file = local.state.company?.name;
      const desk = pull.state.company?.name;
      if (file === undefined) return { kind: "no_name", missing: "file" };
      if (desk === undefined) return { kind: "no_name", missing: "desk" };
      if (!sameName(file, desk)) return { kind: "other_name", file, desk };
    }
  }
  if (bounds.length > 0) return { kind: "bounds", issues: bounds };

  const base = await readBase(root, origin, pull.company_id);
  // Before anything is sent: a misspelt known key must not delete what the Desk holds (0.1.2).
  const misspelt = misspeltFields(base, local.state);
  if (misspelt.length > 0) return { kind: "issues", issues: misspelt };
  const result = mergeState(base, local.state, { ...pull.state, held: pull.held });
  const date = localDate(io.now());
  const entries: ConflictEntry[] = result.notes.map((note) => ({ ...note, date }));
  const companyBack = result.toFiles.some((c) => c.key === "company.md");
  if (local.brokenCompany !== undefined && companyBack) {
    entries.push({
      record: "company.md",
      won: "database",
      message: NOTE.companyBack,
      lost: local.brokenCompany.replace(/\r\n/g, "\n"),
      date,
    });
  }
  let revision = pull.revision;
  let pendingId: string | undefined;
  if (result.toRemote.length > 0) {
    pendingId = await writePending(root, {
      origin,
      company_id: pull.company_id,
      rests_on: pull.revision,
      op: "sync",
      sent: result.toRemote,
      read: local.state,
      state: result.state,
      held: pull.held,
      entries,
      done: { kind: "synced", sent: result.toRemote.length },
    });
    const pushed = await pushChanges(io, origin, token, pull.revision, result.toRemote);
    if (!pushed.ok) {
      // The server's own refusal took nothing; no answer may have, and the file stays.
      if (beforeCommit(pushed)) await dropPending(root, pendingId);
      return failed(pushed, host);
    }
    revision = pushed.data;
  }

  // The POST may have taken long: write only while the lock is still this sync's.
  if (!(await lock.confirm())) {
    if (pendingId === undefined) return { kind: "lost", unwritten: 0, taken: false };
    const carry: Carry = {
      pendingId,
      companyId: pull.company_id,
      read: local.state,
      state: result.state,
      revision,
      held: pull.held,
      entries,
      done: { kind: "synced", sent: result.toRemote.length },
    };
    return { kind: "carry", carry };
  }
  // .upstairs/ may have turned into a link during the POST: then no file is written either,
  // and the pending round stays where it was written.
  if (!(await stateFolderSafe(root))) return { kind: "state_linked" };
  await writeFiles(root, result.state, result.toFiles);
  await appendNotes(root, entries);
  await saveBase(root, io, ids, revision, result.state, entries.length);
  if (pendingId !== undefined) await dropPending(root, pendingId);
  return {
    kind: "synced",
    sent: result.toRemote.length,
    received: result.toFiles.length,
    notes: entries.length,
    generatedStale: [...result.toFiles, ...result.toRemote].some(
      (c) => isGeneratedFrom(c.key) || isAnsweredCard(c),
    ),
  };
}

/**
 * The rebased plan with each item's own fields (`tool`, unknown keys) as the round left them: the
 * merge takes them by the file's number, which the round may have given to another item. An item
 * whose own fields the founder changed in the file since keeps his.
 */
function withOwnFields(rebased: SyncedState, carry: Carry, local: SyncedState): SyncedState {
  const { plan } = rebased;
  if (plan === undefined || carry.state.plan?.week_start !== plan.week_start) return rebased;
  const own = (item: PlanItem | undefined) =>
    Object.fromEntries(FILE_ONLY_ITEM_FIELDS.map((f) => [f, item?.[f]]));
  const at = (state: SyncedState, id: string) => state.plan?.items.find((i) => i.id === id);
  const items = plan.items.map((item) => {
    const left = at(carry.state, item.id);
    const before = at(carry.read, item.id);
    const now = at(local, item.id);
    const edited = before !== undefined && now !== undefined && !sameValue(own(before), own(now));
    return left === undefined || edited ? item : { ...wireItem(item), ...own(left) };
  });
  return { ...rebased, plan: { ...plan, items } };
}

/**
 * Finishes a round the server took, under the lock and without the network. The files may have
 * changed since that round read them; mergeState with its read as the base and its merged state
 * as the database's side rebases those changes on it, renumbering what the server now holds. The
 * files become that state, the lost round's notes and this merge's are written, and the base is
 * what the server holds, so the next sync sends the rebased changes.
 */
async function finish(
  root: string,
  io: Io,
  origin: string,
  carry: Carry,
  lock: HeldLock,
): Promise<RoundEnd> {
  const ids = { origin, companyId: carry.companyId };
  if (!(await stateFolderSafe(root))) return { kind: "state_linked" };
  const local = await readLocal(root);
  if ("issues" in local) return { kind: "issues", issues: local.issues };
  // As in a round: the pending round stays until the field is spelt right.
  const misspelt = misspeltFields(carry.read, local.state);
  if (misspelt.length > 0) return { kind: "issues", issues: misspelt };
  // Files nobody touched since become the round's state as it is, an item's own fields included.
  const rebased = sameValue(carry.read, local.state)
    ? { state: carry.state, toFiles: diffStates(local.state, carry.state), notes: [] }
    : mergeState(carry.read, local.state, { ...carry.state, held: carry.held });
  const date = localDate(io.now());
  const entries = [...carry.entries, ...rebased.notes.map((note) => ({ ...note, date }))];
  if (!(await lock.confirm())) return { kind: "carry", carry };
  // Another sync finished this round while this one waited: it wrote the files and the notes.
  if (!(await pendingIs(root, carry.pendingId))) {
    if (carry.done.kind === "imported") return carry.done;
    return { kind: "synced", sent: carry.done.sent, received: 0, notes: 0, generatedStale: true };
  }
  if (!(await stateFolderSafe(root))) return { kind: "state_linked" };
  await writeFiles(root, withOwnFields(rebased.state, carry, local.state), rebased.toFiles);
  await appendNotes(root, entries);
  await saveBase(root, io, ids, carry.revision, carry.known ?? carry.state, entries.length);
  await dropPending(root, carry.pendingId);
  if (carry.done.kind === "imported") return carry.done;
  return {
    kind: "synced",
    sent: carry.done.sent,
    received: rebased.toFiles.length,
    notes: entries.length,
    // What the finished round sent is not known here any more, so the caller looks.
    generatedStale: true,
  };
}

/**
 * The pending round of an earlier sync, read under the lock after this sync's GET. When the
 * pulled state holds what it sent, it is finished first, as a round that lost its lock, with
 * the pulled revision as its base's: the answer that carried its own revision never arrived,
 * and the pulled one is the server's, with the Desk's later changes left for the normal round,
 * since the base is the round's merged state, not the pulled one. When that is not certain, the
 * files take the round's numbers all the same, but the base only what the server is known to
 * hold (knownState), so the normal round sends the rest, and nothing the server holds under
 * those numbers goes twice. When the server took nothing, the file goes. A file
 * that does not read, or names another server or company, goes with one line.
 */
async function recover(
  root: string,
  io: Io,
  origin: string,
  pull: SyncPull,
  lock: HeldLock,
): Promise<RoundEnd | { kind: "none" }> {
  if (!(await stateFolderSafe(root))) return { kind: "state_linked" };
  const read = await readPending(root);
  if (read.kind === "none") return { kind: "none" };
  const pending = read.kind === "ok" ? read.pending : undefined;
  if (
    pending === undefined ||
    pending.origin !== origin ||
    pending.company_id !== pull.company_id
  ) {
    io.err(copy.sync.pendingDropped);
    await dropPending(root);
    return { kind: "none" };
  }
  const taken = pendingTaken(pending, pull);
  const known = taken ? { state: pending.state, held: pending.sent } : knownState(pending, pull);
  if (known === undefined) {
    await dropPending(root);
    return { kind: "none" };
  }
  const carry: Carry = {
    pendingId: pending.id,
    companyId: pending.company_id,
    read: pending.read,
    state: pending.state,
    ...(taken ? {} : { known: known.state }),
    revision: pull.revision,
    held: pending.held,
    // What the Desk removed since the round was sent leaves the files with a note.
    entries: [...pending.entries, ...goneEntries(known.held, pull, localDate(io.now()))],
    // A round sent again counts there, in the normal round after this.
    done: taken ? pending.done : { kind: "synced", sent: 0 },
  };
  const end = await finish(root, io, origin, carry, lock);
  // A broken file is no "did not sync": the Desk has the round, kept here for the next sync.
  return end.kind === "issues" ? { ...end, unwritten: carry.entries.length } : end;
}

/** The normal round's outcome with the finished pending round's counts in it. */
function withRecovered(end: SyncOutcome, recovered: Done | undefined): SyncOutcome {
  if (recovered === undefined) return end;
  // The recovery wrote files, notes and the base: the founder hears that before the failure.
  if (!synced(end)) return { kind: "partial", done: recovered, failure: end };
  if (recovered.kind === "imported") return recovered;
  if (end.kind !== "synced" || recovered.kind !== "synced") return end;
  return {
    kind: "synced",
    sent: end.sent + recovered.sent,
    received: end.received + recovered.received,
    notes: end.notes + recovered.notes,
    generatedStale: end.generatedStale || recovered.generatedStale,
  };
}

/** Whether this device holds a token for the server, without a network call. */
export async function signedIn(io: Io): Promise<boolean> {
  const origin = serverOrigin(io.env);
  if (origin === undefined) return false;
  const read = await readCredentials(io.env);
  return read.ok && signIns(read, origin).length > 0;
}

/** `work` under the store's lock; a lock that stays busy is the outcome busy. */
async function locked<T>(
  store: FolderStore,
  work: (lock: HeldLock) => Promise<T>,
): Promise<T | { kind: "busy" } | { kind: "state_linked" }> {
  try {
    return await store.withLock(work);
  } catch (error) {
    if (error instanceof StoreError && error.code === "busy") return { kind: "busy" };
    // .upstairs/ turned into a link during the round (after its own check, during the POST):
    // the outcome names it, and the pending round stays for the next sync.
    if (error instanceof StateFolderLinked) return { kind: "state_linked" };
    throw error;
  }
}

/**
 * Finishes a round the server took, up to SYNC_ROUNDS times while another writer keeps taking
 * the lock. When none can, the outcome names the notes that were not written, so none is lost
 * without a word.
 */
async function finishCarried(
  store: FolderStore,
  root: string,
  io: Io,
  origin: string,
  carry: Carry,
): Promise<SyncOutcome> {
  let open = carry;
  for (let attempt = 1; attempt <= SYNC_ROUNDS; attempt += 1) {
    const end = await locked(store, (lock) => finish(root, io, origin, open, lock));
    if (end.kind === "carry") {
      open = end.carry;
      continue;
    }
    if (synced(end)) return end;
    if (end.kind === "state_linked") return end;
    // A file the founder broke during the POST is no lock loss: the issues stay in the outcome,
    // with the notes the files did not get.
    if (end.kind === "issues") return { ...end, unwritten: open.entries.length };
    break;
  }
  // Another writer held the lock for every try (the lock outcome busy, or a lock taken again).
  return { kind: "lost", unwritten: open.entries.length, taken: true };
}

/**
 * The sign-in for a folder that was never synced, when this device has several: each Desk is
 * asked, and only a Desk with the name in company.md is the folder's. When none has it, a single
 * empty Desk is the one a first import can go to. Anything else is not guessed.
 */
async function deskFor(
  root: string,
  io: Io,
  origin: string,
  list: Credential[],
): Promise<Credential | SyncOutcome> {
  const local = await readLocal(root);
  if ("issues" in local) return { kind: "issues", issues: local.issues };
  if (local.companyIssues.length > 0) return { kind: "issues", issues: local.companyIssues };
  const name = local.state.company?.name;
  if (name === undefined) return { kind: "which_company", count: list.length };
  const named: Credential[] = [];
  const empty: Credential[] = [];
  let other: string | undefined;
  let failure: SyncOutcome | undefined;
  for (const credential of list) {
    const pulled = await pullState(io, origin, credential.token);
    if (!pulled.ok) {
      failure ??= failed(pulled, new URL(origin).host);
      continue;
    }
    const desk = pulled.data.state.company?.name;
    if (desk !== undefined && sameName(desk, name)) named.push(credential);
    else if (isEmpty(pulled.data.state)) empty.push(credential);
    else other ??= desk;
  }
  const [own] = named;
  if (own !== undefined && named.length === 1) return own;
  // A Desk that did not answer could be this folder's, so an empty one is not taken for it.
  if (named.length === 0 && failure !== undefined) return failure;
  const [free] = empty;
  if (named.length === 0 && free !== undefined && empty.length === 1) return free;
  if (named.length === 0 && empty.length === 0 && other !== undefined) {
    return { kind: "other_name", file: name, desk: other };
  }
  return { kind: "which_company", count: list.length };
}

/**
 * Syncs the project at `root` with the company it belongs to, by the one of this device's
 * sign-ins that is its own (bound.ts). `auto` is a sync that runs
 * by itself (`upstairs mcp`, after a write), which never connects a new folder.
 */
export async function syncProject(
  root: string,
  io: Io,
  opts: { auto?: boolean } = {},
): Promise<SyncOutcome> {
  const origin = serverOrigin(io.env);
  if (origin === undefined) return { kind: "bad_url" };
  const host = new URL(origin).host;
  const read = await readCredentials(io.env);
  if (!read.ok) return { kind: "credentials", read };
  const list = signIns(read, origin);
  if (list.length === 0) return { kind: "signed_out", host };
  const folder = await kindOf(join(root, FOLDER));
  if (folder === "absent") return { kind: "no_folder" };
  if (folder !== "dir") return { kind: "not_a_folder" };
  if (!(await stateFolderSafe(root))) return { kind: "state_linked" };
  // Whose folder this is comes before any request: another company's folder sends nothing.
  const owner = await folderOwner(root);
  if (owner.kind === "broken") return { kind: "owner_unknown" };
  const bound = owner.kind === "company" ? owner.id : undefined;
  // Whatever is in it: a second company's new project would fill with the first one's files.
  if (bound === undefined && opts.auto === true) return { kind: "never_synced" };
  let credential = ownSignIn(owner, list);
  if (owner.kind === "company" && credential === undefined) {
    return owner.origin === origin
      ? { kind: "other_company", desk: undefined }
      : { kind: "other_server", from: new URL(owner.origin).host, host };
  }
  if (credential === undefined && list.length === 1) credential = list[0];
  if (credential === undefined) {
    const found = await deskFor(root, io, origin, list);
    if ("kind" in found) return found;
    credential = found;
  }

  const store = new FolderStore(root, { lockWaitMs: LOCK_WAIT_MS });
  let last: SyncOutcome = { kind: "stale" };
  // An earlier sync's round this sync finished: its counts join the summary.
  let recovered: Done | undefined;
  for (let attempt = 1; attempt <= SYNC_ROUNDS; attempt += 1) {
    if (last.kind === "try_again" && attempt > 1) await io.sleep(last.waitMs);
    const before = await baseRevision(root);
    const pulled = await pullState(io, origin, credential.token);
    if (!pulled.ok) {
      last = failed(pulled, host);
      if (again(last)) continue;
      return withRecovered(last, recovered);
    }
    const pull = pulled.data;
    // The server's own word on the token's company, before anything is read or sent.
    if (bound !== undefined && bound !== pull.company_id) {
      return withRecovered({ kind: "other_company", desk: pull.state.company?.name }, recovered);
    }
    // Another sync of this folder (a second tool's server) can pull later and write first. Its
    // base is then newer than this pull, and merging the older one over it would take back what
    // it brought. A base that was newer before the GET is a server set back, which is merged.
    const overtaken = async (): Promise<boolean> => {
      const now = await baseRevision(root);
      return now !== undefined && now > pull.revision && now !== before;
    };
    const pending = await locked(store, async (lock) =>
      (await overtaken()) ? ({ kind: "stale" } as const) : recover(root, io, origin, pull, lock),
    );
    if (pending.kind === "stale") {
      last = pending;
      continue;
    }
    if (pending.kind === "carry") {
      const end = await finishCarried(store, root, io, origin, pending.carry);
      if (!synced(end)) return end;
      // Finished without the network: the Desk's later changes still wait for a round.
      recovered = end;
      last = { kind: "stale" };
      continue;
    }
    if (pending.kind !== "none") {
      if (!synced(pending)) return pending;
      recovered = pending;
    }
    const end = await locked(store, async (lock) => {
      if (await overtaken()) return { kind: "stale" } as const;
      return round({
        ...{ root, io, origin, token: credential.token, host, pull, lock },
        bound: bound !== undefined,
      });
    });
    // The server took this round: it is finished, never merged and sent again.
    if (end.kind === "carry") {
      return withRecovered(await finishCarried(store, root, io, origin, end.carry), recovered);
    }
    last = end;
    if (!again(last)) return withRecovered(last, recovered);
  }
  return withRecovered(last, recovered);
}
