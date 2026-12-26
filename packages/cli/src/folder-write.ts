import { readFile, rm, rmdir } from "node:fs/promises";
import { isUtf8 } from "node:buffer";
import { join, resolve } from "node:path";
import {
  BASE_FILE,
  DecisionSchema,
  DeskSchema,
  FOLDER,
  keptItemIds,
  ParkedSchema,
  parseBaseCopy,
  parseDesk,
  PlanItemSchema,
  WEEKS_FOLDER,
  WeekStartSchema,
  writeFolderFile,
  type Issue,
  type Result,
} from "@upstairs/core";
import { FolderStore, StoreError } from "@upstairs/core/store";
import { z } from "zod";
import { folderProblem } from "./commands/doctor.ts";
import { ignoreSyncState } from "./commands/setup.ts";
import { copy } from "./copy.ts";
import type { Io } from "./io.ts";
import { findRoot } from "./root.ts";
import { hasCode, kindOf } from "./skills.ts";
import {
  readStateFile,
  removeStateFile,
  StateFolderLinked,
  stateFolderSafe,
  writeSyncFile,
} from "./sync/state-files.ts";
import { syncAfterWrite, syncsAfterWrite } from "./sync/after-write.ts";
import { PENDING_FILE } from "./sync/pending.ts";
import { oneLine } from "./text.ts";

// What the CLI's write commands share: `upstairs desk`, `upstairs parked` (call 363, decision
// 208) and `upstairs week new` all of it, `upstairs team` the lock: the project root,
// one write under the folder's lock, and the one-entry undo journal in `.upstairs/`. A write
// takes the FolderStore lock that `upstairs mcp` and sync take, reads its files under it, and
// right before it writes reads them once more: a file someone changed without the lock (a hand
// edit) refuses the write as busy, so no change is lost. Signed in, the write is synced after,
// as `upstairs mcp` syncs after a write tool (call 358).

/** The files these commands read and write, inside `upstairs/`. */
export type LogName = "desk.md" | "parked.md" | "decisions.md" | "plan.md";

/** Each log's text under the lock; `undefined` when there is no such file. */
export type LogTexts = Readonly<Record<LogName, string | undefined>>;

/** How long a command waits for the lock: longer than a sync of `upstairs mcp` holds it (call 377). */
const LOCK_WAIT_MS = 12_000;

/** The undo journal (call 363): the last change of `desk`, `parked`, `decide`, `done` or `week new`. */
export const UNDO_FILE = "undo.json";

/**
 * One record a change touched, as it was and as the change left it. A card or an idea changes
 * status; a choice adds a decision, a planned idea adds a plan item to the week `week_start`.
 * An older upstairs does not know the later kinds and reads such a journal as none.
 */
const JournalChange = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("card"), before: DeskSchema, after: DeskSchema }).strict(),
  z.object({ kind: z.literal("idea"), before: ParkedSchema, after: ParkedSchema }).strict(),
  z.object({ kind: z.literal("decision"), added: DecisionSchema }).strict(),
  z
    .object({ kind: z.literal("plan_item"), week_start: WeekStartSchema, added: PlanItemSchema })
    .strict(),
  // `upstairs done`: the item as it was and as done.
  z
    .object({
      kind: z.literal("item_done"),
      week_start: WeekStartSchema,
      before: PlanItemSchema,
      after: PlanItemSchema,
    })
    .strict(),
  // `upstairs decide <id> --confirm | --discard` in a folder that never synced: the reported
  // entry, its place in the log and, for a yes, the entry that stands now.
  z
    .object({
      kind: z.literal("settled"),
      at: z.number().int().min(0),
      before: DecisionSchema,
      after: DecisionSchema.optional(),
    })
    .strict(),
  // The same through the Desk: the event its undo names.
  z.object({ kind: z.literal("settled_desk"), event: z.uuid(), decision: DecisionSchema }).strict(),
  // `upstairs week new`: plan.md's whole text as it was and as the new week, so the undo gives
  // back every byte; the parked ideas that went in; and whether the step made the week file.
  z
    .object({
      kind: z.literal("week"),
      from: WeekStartSchema,
      to: WeekStartSchema,
      before: z.string(),
      after: z.string(),
      kept: z.boolean(),
      ideas: z.array(z.object({ before: ParkedSchema, after: ParkedSchema }).strict()),
    })
    .strict(),
]);
export type JournalChange = z.output<typeof JournalChange>;

const JournalSchema = z
  .object({
    version: z.literal(1),
    at: z.string().max(64),
    changes: z.array(JournalChange).min(1).max(4),
  })
  .strict();
export type Journal = z.output<typeof JournalSchema>;

export type JournalRead = { kind: "none" } | { kind: "bad" } | { kind: "ok"; journal: Journal };

/** The journal, read without following a link; a file that does not read is `bad`. */
export async function readJournal(root: string): Promise<JournalRead> {
  if (!(await stateFolderSafe(root))) return { kind: "bad" };
  const text = await readStateFile(root, UNDO_FILE);
  if (text === undefined) return { kind: "none" };
  if (text === "not_a_file") return { kind: "bad" };
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { kind: "bad" };
  }
  const parsed = JournalSchema.safeParse(value);
  return parsed.success ? { kind: "ok", journal: parsed.data } : { kind: "bad" };
}

/** The journal after a change: the git-ignore line first, then the file, as sync writes its own. */
async function saveJournal(root: string, journal: Journal): Promise<void> {
  await ignoreSyncState(root);
  await writeSyncFile(
    root,
    UNDO_FILE,
    `${JSON.stringify(JournalSchema.parse(journal), null, 2)}\n`,
  );
}

/** The project root of a command, or the exit code after the line that says why there is none. */
export async function deskRoot(io: Io): Promise<string | number> {
  const root = (await findRoot(io.cwd)) ?? resolve(io.cwd);
  const problem = await folderProblem(root);
  if (problem === undefined) return root;
  io.err(problem.kind === "absent" ? copy.team.noFolder : copy.team.notAFolder(problem.path));
  return 1;
}

/** A log at a path that is a link or a folder: never read or written through. */
class NotAFile extends Error {
  readonly path: string;
  constructor(path: string) {
    super(`${path} is not a file`);
    this.name = "NotAFile";
    this.path = path;
  }
}

/** Files the commands here read and never edit: the runs, and the plan of a past week. */
type ReadOnlyName = "runs.md" | `${typeof WEEKS_FOLDER}/${string}.md`;

/** A log's text, `undefined` when it is absent. */
async function readLog(root: string, name: LogName | ReadOnlyName): Promise<string | undefined> {
  const path = join(root, FOLDER, name);
  const kind = await kindOf(path);
  if (kind === "absent") return undefined;
  if (kind !== "file") throw new NotAFile(`${FOLDER}/${name}`);
  return readFile(path, "utf8");
}

/**
 * A log for a command that only reads it, without the lock: its text, `undefined` when it is
 * absent, or the exit code after the line for a log that is a link or a folder.
 */
export async function readLogOnce(
  root: string,
  io: Io,
  name: LogName | ReadOnlyName,
): Promise<string | undefined | number> {
  try {
    return await readLog(root, name);
  } catch (error) {
    if (!(error instanceof NotAFile)) throw error;
    io.err(copy.issue(error.path, copy.team.notAFile));
    return 1;
  }
}

/** Whether a log that is there is UTF-8, so that its text written again is the same bytes. */
export async function isUtf8Log(root: string, name: LogName): Promise<boolean> {
  return isUtf8(await readFile(join(root, FOLDER, name)));
}

/**
 * The plan item ids a new item must not get besides the plan's own: those of the kept weeks, and
 * those the cards name, since a second device has the cards and not the week files.
 */
export async function takenItemIds(root: string, deskText: string | undefined): Promise<string[]> {
  const desk = logValue(deskText, "desk.md", parseDesk, []);
  const cards = desk.ok ? desk.value.flatMap((c) => c.plan_item ?? []) : [];
  return [...(await keptItemIds(root)), ...cards];
}

async function readLogs(root: string): Promise<LogTexts> {
  return {
    "desk.md": await readLog(root, "desk.md"),
    "parked.md": await readLog(root, "parked.md"),
    "decisions.md": await readLog(root, "decisions.md"),
    "plan.md": await readLog(root, "plan.md"),
  };
}

/**
 * Whether decision `id` may be on the Desk already: the base of the last sync holds it, or a
 * sync round is unfinished (`.upstairs/pending.json`), which may have sent it. A recorded
 * decision stays on the Desk, and the next sync would put it back into decisions.md (call 367),
 * so an undo leaves it.
 */
export async function reachedDesk(root: string, id: string): Promise<boolean> {
  if ((await readStateFile(root, PENDING_FILE)) !== undefined) return true;
  const text = await readStateFile(root, BASE_FILE);
  if (text === undefined || text === "not_a_file") return false;
  const base = parseBaseCopy(text);
  // A base that does not read is no proof either way; the next sync starts without it.
  return base.ok && base.value.state.decisions.some((d) => d.id === id);
}

/**
 * Whether the plan of the week `week`, or of a later one, may be on the Desk already, as
 * `reachedDesk` asks it of a decision. The Desk never goes back to an older week, and the next
 * sync would bring the newer plan back into plan.md (call 233), so an undo leaves it.
 */
export async function weekReachedDesk(root: string, week: string): Promise<boolean> {
  if ((await readStateFile(root, PENDING_FILE)) !== undefined) return true;
  const text = await readStateFile(root, BASE_FILE);
  if (text === undefined || text === "not_a_file") return false;
  const base = parseBaseCopy(text);
  return base.ok && (base.value.state.plan?.week_start ?? "") >= week;
}

/** Where the plan of a past week is kept, from the project root: upstairs/weeks/2026-12-21.md. */
export const weekPath = (week: string): string => `${FOLDER}/${WEEKS_FOLDER}/${week}.md`;

/** The kept file of a week against the plan text it should hold. */
export type KeptWeek = "absent" | "same" | "differs" | { notAFile: string };

/** Looks at a week's kept file, never through a link, neither its own nor its folder's. */
export async function keptWeek(root: string, week: string, text: string): Promise<KeptWeek> {
  const folder = await kindOf(join(root, FOLDER, WEEKS_FOLDER));
  if (folder === "absent") return "absent";
  if (folder !== "dir") return { notAFile: `${FOLDER}/${WEEKS_FOLDER}` };
  const path = join(root, weekPath(week));
  const kind = await kindOf(path);
  if (kind === "absent") return "absent";
  if (kind !== "file") return { notAFile: weekPath(week) };
  return (await readFile(path, "utf8")) === text ? "same" : "differs";
}

/** Takes a week's kept file away, and the folder with it when that is empty now. */
async function removeKeptWeek(root: string, week: string): Promise<void> {
  await rm(join(root, weekPath(week)), { force: true });
  try {
    await rmdir(join(root, FOLDER, WEEKS_FOLDER));
  } catch (error) {
    if (!hasCode(error, "ENOTEMPTY", "EEXIST", "ENOENT")) throw error;
  }
}

/**
 * Runs `work` while this process holds the folder's lock, the one `upstairs mcp`'s tools and
 * sync take, waiting up to LOCK_WAIT_MS for it. A lock that stays taken throws `busy`.
 */
export function withFolderLock<R>(root: string, work: () => Promise<R>): Promise<R> {
  return new FolderStore(root, { lockWaitMs: LOCK_WAIT_MS }).withLock(work);
}

/** Whether the error is the lock's or a file's `busy`. */
export function isBusy(error: unknown): boolean {
  return error instanceof StoreError && error.code === "busy";
}

/** What a command's work decided under the lock. */
export type Work =
  | { kind: "refused"; lines: string[] }
  | { kind: "issues"; issues: Issue[] }
  | {
      kind: "write";
      /** The files in the order they are written: a decision or a plan item before its card or idea. */
      writes: [LogName, string][];
      /**
       * The kept file of a past week: `keep` makes it before the logs are written, so a stop
       * between the two loses no plan; `remove` takes it away after them.
       */
      weekFile?: { act: "keep" | "remove"; week: string; text: string };
      /** The journal of this change, or `drop` for an undo, which leaves nothing to undo. */
      journal: Journal | "drop";
      /** The lines that say what changed. */
      out: string[];
      /**
       * The line in the place of `copy.desk.undoHint` when this device syncs right after the
       * write, which then puts the change where the undo no longer reaches it (a choice).
       */
      syncedHint?: string;
      /** Words a failed sync after this write, in place of `copy.sync.afterWriteFailed`. */
      syncFailed?: (reason: string) => string;
    };

/** The lines for a file that does not read. */
export function printIssues(io: Io, issues: Issue[]): void {
  io.err(copy.desk.issues);
  for (const issue of issues) io.err(copy.issue(issue.path, oneLine(issue.message)));
}

/** Why a journal could not be saved, on one line. */
function journalProblem(error: unknown): string {
  if (error instanceof StateFolderLinked) return error.message;
  return oneLine(error instanceof Error ? error.message : String(error));
}

/**
 * Brings the generated files up to date after the founder changed a decision or the plan, signed
 * in or not, so a tool that reads AGENTS.md alone sees it. Only where upstairs has its section already; the
 * change itself stands whatever happens here, so a failure is one line.
 */
async function updateAgents(root: string, io: Io): Promise<void> {
  try {
    const { generate, readAgentsSection } = await import("./generate.ts");
    const agents = await readAgentsSection(root);
    if (agents.kind === "file" && agents.section !== undefined) await generate(root, io);
  } catch {
    io.err(copy.sync.agentsNotUpdated);
  }
}

/**
 * Runs `work` on the logs under the folder's lock and writes what it returns, then prints its
 * lines, syncs when this device is signed in, and returns the exit code. A signed-in device
 * prints the work's `syncedHint` instead of the undo hint, when it has one. Under the lock, the old
 * journal goes before the first file is written, and the new one is saved after the last: a
 * journal never names a change that did not land, and never outlives the change after it. When
 * the new journal cannot be saved, the change stands with nothing to undo, and the command says
 * so and exits 1, as a partial `logout` does (call 387).
 */
export async function editLogs(
  root: string,
  io: Io,
  work: (texts: LogTexts) => Promise<Work> | Work,
): Promise<number> {
  let done: Work;
  let unkept: string | undefined;
  try {
    done = await withFolderLock(root, async () => {
      // .upstairs/ is checked before any file changes, so a write never lands without its journal.
      if (!(await stateFolderSafe(root))) throw new StateFolderLinked();
      const texts = await readLogs(root);
      const decided = await work(texts);
      if (decided.kind !== "write") return decided;
      for (const [name] of decided.writes) {
        if ((await readLog(root, name)) !== texts[name]) {
          throw new StoreError("busy", copy.busy, `${FOLDER}/${name}`);
        }
      }
      const { weekFile } = decided;
      if (weekFile !== undefined) {
        const now = await keptWeek(root, weekFile.week, weekFile.text);
        if (now !== (weekFile.act === "keep" ? "absent" : "same")) {
          throw new StoreError("busy", copy.busy, weekPath(weekFile.week));
        }
      }
      // Before the first write: a failure here still means nothing changed.
      await removeStateFile(root, UNDO_FILE);
      if (weekFile?.act === "keep") {
        await writeFolderFile(root, `${WEEKS_FOLDER}/${weekFile.week}.md`, weekFile.text);
      }
      for (const [name, text] of decided.writes) await writeFolderFile(root, name, text);
      if (weekFile?.act === "remove") await removeKeptWeek(root, weekFile.week);
      if (decided.journal !== "drop") {
        try {
          await saveJournal(root, decided.journal);
        } catch (error) {
          unkept = journalProblem(error);
        }
      }
      return decided;
    });
  } catch (error) {
    if (isBusy(error)) {
      io.err(copy.busy);
      return 1;
    }
    if (error instanceof StateFolderLinked) {
      io.err(copy.desk.stateLinked);
      return 1;
    }
    if (error instanceof NotAFile) {
      io.err(copy.issue(error.path, copy.team.notAFile));
      return 1;
    }
    throw error;
  }
  if (done.kind === "refused") {
    for (const line of done.lines) io.err(line);
    return 1;
  }
  if (done.kind === "issues") {
    printIssues(io, done.issues);
    return 1;
  }
  if (done.writes.some(([name]) => name === "decisions.md" || name === "plan.md")) {
    await updateAgents(root, io);
  }
  if (unkept !== undefined) {
    // The change landed, so its lines stand; only the undo is not there.
    for (const line of done.out) if (line !== copy.desk.undoHint) io.out(line);
    io.err(copy.desk.notKept(unkept));
    await syncAfterWrite(root, io);
    return 1;
  }
  const syncs = await syncsAfterWrite(io, done.syncFailed);
  if (syncs && done.syncedHint !== undefined) {
    // "Goes to your Desk" is said only once the sync went through; a failed one leaves the
    // undo hint, because the local undo still works.
    for (const line of done.out) if (line !== copy.desk.undoHint) io.out(line);
    const synced = await syncAfterWrite(root, io, syncs, done.syncFailed);
    io.out(synced ? done.syncedHint : copy.desk.undoHint);
    return 0;
  }
  for (const line of done.out) io.out(line);
  await syncAfterWrite(root, io, syncs, done.syncFailed);
  return 0;
}

/** Drops the undo journal under the folder's lock. */
export function dropJournal(root: string): Promise<void> {
  return withFolderLock(root, () => removeStateFile(root, UNDO_FILE));
}

/** The founder's date today on this machine, `YYYY-MM-DD`. */
export function today(io: Io): string {
  const now = io.now();
  const two = (n: number): string => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}

/** The time of a change for the journal. */
export function stamp(io: Io): string {
  return io.now().toISOString();
}

/** A log's value from its text, or the issues of a file that does not read; absent is `empty`. */
export function logValue<T>(
  text: string | undefined,
  name: LogName,
  parse: (text: string, path: string) => Result<T>,
  empty: T,
): Result<T> {
  return text === undefined ? { ok: true, value: empty } : parse(text, `${FOLDER}/${name}`);
}

/**
 * The text of a value, checked to read back the same, as the stores check each write
 * (`runEdit` in core). A value that would not is a bug, never the founder's.
 */
export function rendered<T>(
  value: T,
  name: LogName,
  render: (value: T) => string,
  parse: (text: string, path: string) => Result<T>,
): string {
  const text = render(value);
  const back = parse(text, `${FOLDER}/${name}`);
  if (!back.ok || render(back.value) !== text) {
    throw new Error(`${FOLDER}/${name} would not read back the same after this change`);
  }
  return text;
}

export const refused = (...lines: string[]): Work => ({ kind: "refused", lines });
export const withIssues = (issues: Issue[]): Work => ({ kind: "issues", issues });
