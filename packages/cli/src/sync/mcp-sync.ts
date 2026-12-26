import { parseSyncFile, SYNC_FILE, type SyncTool } from "@upstairs/core";
import type { Change, CompanyStore, LoadResult } from "@upstairs/core/mcp";
import { failureLine, regenerateAfterSync } from "../commands/sync.ts";
import { copy } from "../copy.ts";
import type { Io } from "../io.ts";
import { oneLine } from "../text.ts";
import { credentialsLine, signedInHere } from "./after-write.ts";
import { namingTool, syncProject, type SyncOutcome } from "./engine.ts";
import { stateText } from "./state-files.ts";

// `upstairs mcp`'s sync (call 358): when this device is signed in, the server syncs at its start
// within 5 seconds after a write, one sync per burst of writes, and before a read tool answers
// (row 1 of the plan to 2027-01-19), so an open session and a new one see what the founder
// decided on the Desk at their next call. Every line goes to stderr,
// which the tool keeps in its server log: stdout carries only the protocol. A failed sync is one
// line and never fails a tool call; the next write or the next start tries again. Signed out,
// nothing here runs, so the server makes no network call (spec 7.2, decision 145). Each of its
// requests names the AI tool it serves, as one word of core's fixed list (row 12).

/** After a write, the sync waits this long for more writes, so a burst is one sync. */
export const SYNC_DELAY_MS = 1_000;

/** How long a read tool waits for the sync before it answers from the files as they are. */
export const READ_WAIT_MS = 3_000;
/** Reads this close together share one sync: the server allows a device 60 requests a minute. */
export const READ_SHARE_MS = 2_000;
/** After the server said too many, reads answer from the files for this long. */
export const READ_PAUSE_MS = 30_000;

/** The AI tool the server serves, once its client has named itself. */
type ToolOf = () => SyncTool | undefined;

/** A moment on two clocks: the steady one stops while a laptop sleeps, the wall clock can jump. */
type Moment = { steady: number; wall: number };
const moment = (): Moment => ({ steady: performance.now(), wall: Date.now() });
/** The milliseconds since `then`, by whichever clock says more. */
const since = (then: Moment): number =>
  Math.max(performance.now() - then.steady, Math.abs(Date.now() - then.wall));

export type McpSync = {
  /**
   * Waits until the files hold the Desk's state of now, at most READ_WAIT_MS: undefined when
   * they do, else the time of the last sync that went through (null before the first one).
   */
  fresh(): Promise<{ last_synced: string | null } | undefined>;
  /** A tool wrote to upstairs/: sync within SYNC_DELAY_MS, or after the sync that runs now. */
  written(): void;
  /** Runs a pending sync now and waits for it, as the server stops. */
  flush(): Promise<void>;
  /** Resolves once no sync is pending or running. */
  settled(): Promise<void>;
};

/** Why a sync did not go through, in one line; undefined when it went through. */
function reason(outcome: SyncOutcome): string | undefined {
  if (outcome.kind === "imported" || outcome.kind === "synced") return undefined;
  if (outcome.kind === "partial") {
    // The finished earlier round wrote the files: the line says so before why the rest stopped.
    const inner = reason(outcome.failure);
    return inner === undefined ? undefined : copy.sync.partial(inner);
  }
  if (outcome.kind === "issues" || outcome.kind === "bounds") return copy.sync.mcpIssues;
  if (outcome.kind === "credentials") return credentialsLine(outcome.read);
  return failureLine(outcome);
}

/**
 * One sync of the project at `root`, as `upstairs mcp` runs it after a write and `upstairs desk`
 * and `upstairs parked` after theirs: every line on stderr, a sync that did not go through as
 * one line that `failed` words, and never a throw, so no caller fails over it. True when the
 * sync went through.
 */
export async function syncOnce(
  root: string,
  io: Io,
  failed: (reason: string) => string,
): Promise<boolean> {
  return (await syncQuietly(root, io, failed)) === "done";
}

/**
 * syncOnce for a caller that reads upstairs/ next: true once upstairs/ holds the Desk's state,
 * also when the files generated from it could not be updated, which is a line of its own.
 */
export async function syncFiles(
  root: string,
  io: Io,
  failed: (reason: string) => string,
): Promise<boolean> {
  const end = await syncQuietly(root, io, failed);
  return end === "done" || end === "stale_files";
}

/**
 * syncFiles for a caller that goes on without a Desk once sync is not open for the account (an
 * ended plan): `not_open` then, with every line printed but that one, which the caller words.
 */
export async function syncFilesIfOpen(
  root: string,
  io: Io,
  failed: (reason: string) => string,
): Promise<"done" | "not_open" | "failed"> {
  const lines: string[] = [];
  const end = await syncQuietly(root, { ...io, err: (line) => lines.push(line) }, failed);
  const own = end === "not_open" ? failed(copy.sync.notOpen) : undefined;
  for (const line of lines) if (line !== own) io.err(line);
  if (end === "not_open") return "not_open";
  return end === "done" || end === "stale_files" ? "done" : "failed";
}

/**
 * syncOnce's work: `stale_files` when the sync went through but the generated files did not.
 * `filesOld` updates them even when this sync changed nothing, after such a failure.
 */
async function syncQuietly(
  root: string,
  io: Io,
  failed: (reason: string) => string,
  filesOld = false,
): Promise<"done" | "stale_files" | "failed" | "too_many" | "not_open"> {
  try {
    const outcome = await syncProject(root, io, { auto: true });
    const line = reason(outcome);
    if (line !== undefined) {
      io.err(failed(line));
      const last = outcome.kind === "partial" ? outcome.failure : outcome;
      return last.kind === "too_many" || last.kind === "not_open" ? last.kind : "failed";
    }
    if (outcome.kind !== "synced") return "done";
    if (outcome.notes > 0) io.err(copy.sync.conflicted(outcome.notes));
    if ((outcome.generatedStale || filesOld) && !(await regenerateAfterSync(root, io, true))) {
      io.err(failed(copy.sync.generatedFailed));
      return "stale_files";
    }
    return "done";
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    io.err(failed(oneLine(message)));
    return "failed";
  }
}

/** Whether `work` ends within `ms`. */
async function within(ms: number, work: Promise<void> | undefined): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  try {
    return await Promise.race([Promise.resolve(work).then(() => true), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** When this folder last synced, from `.upstairs/sync.json`. */
async function lastSynced(root: string): Promise<string | null> {
  const text = await stateText(root, SYNC_FILE);
  const read = text === undefined ? undefined : parseSyncFile(text);
  return read?.ok ? read.value.synced_at : null;
}

class Scheduler implements McpSync {
  readonly #root: string;
  readonly #io: Io;
  readonly #delayMs: number;
  readonly #tool: ToolOf;
  /** A sync of this session named the tool. */
  #told = false;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #running: Promise<void> | undefined;
  #dirty = false;
  /** When the running sync began, and the last one that ended. */
  #began = moment();
  #last: { began: Moment; ok: boolean } | undefined;
  #tooMany: Moment | undefined;
  /** The generated files missed a change; each sync tries again until they have it. */
  #filesOld = false;

  constructor(root: string, io: Io, delayMs: number, tool: ToolOf) {
    this.#root = root;
    this.#io = io;
    this.#delayMs = delayMs;
    this.#tool = tool;
  }

  written(): void {
    if (this.#running !== undefined) {
      this.#dirty = true;
      return;
    }
    this.#timer ??= setTimeout(() => this.#start(), this.#delayMs);
  }

  start(): void {
    this.#start();
  }

  async flush(): Promise<void> {
    if (this.#timer !== undefined) this.#start();
    await this.settled();
  }

  async fresh(): Promise<{ last_synced: string | null } | undefined> {
    const answer = await this.#freshness();
    // The start's sync runs before the client names itself, and a read right after it shares
    // it: one more sync, which no read waits for, names the tool.
    if (!this.#told && this.#tooMany === undefined && this.#tool() !== undefined) this.written();
    return answer;
  }

  async #freshness(): Promise<{ last_synced: string | null } | undefined> {
    const asked = moment();
    const old = async (): Promise<{ last_synced: string | null }> => ({
      last_synced: await lastSynced(this.#root),
    });
    // A sync that hangs already had its wait; each further read would add 3 seconds more.
    if (this.#running !== undefined && since(this.#began) >= READ_WAIT_MS) return old();
    if (this.#tooMany !== undefined && since(this.#tooMany) < READ_PAUSE_MS) return old();
    for (;;) {
      // Only a sync that began about now, or later, has read what the Desk holds now.
      const last = this.#last;
      if (last !== undefined && since(last.began) - since(asked) <= READ_SHARE_MS) {
        return last.ok ? undefined : old();
      }
      if (this.#running === undefined) this.#start();
      const left = READ_WAIT_MS - since(asked);
      if (left <= 0 || !(await within(left, this.#running))) return old();
    }
  }

  async settled(): Promise<void> {
    while (this.#running !== undefined) await this.#running;
  }

  #start(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    if (this.#running !== undefined) {
      this.#dirty = true;
      return;
    }
    this.#began = moment();
    this.#running = this.#once().finally(() => {
      this.#running = undefined;
      if (this.#dirty) {
        this.#dirty = false;
        this.#start();
      }
    });
  }

  async #once(): Promise<void> {
    const began = this.#began;
    const tool = this.#tool();
    if (tool !== undefined) this.#told = true;
    const io = namingTool(this.#io, tool);
    const end = await syncQuietly(this.#root, io, copy.sync.mcpFailed, this.#filesOld);
    const ok = end === "done" || end === "stale_files";
    if (ok) this.#filesOld = end === "stale_files";
    this.#tooMany = end === "too_many" ? moment() : undefined;
    this.#last = { began, ok };
  }
}

/**
 * The sync of `upstairs mcp` for the project at `root`, or undefined when this device is not
 * signed in to the server, which then makes no network call. It reads only the credentials
 * file to decide. `atStart` syncs once right away.
 */
export async function startMcpSync(
  root: string,
  io: Io,
  opts: { atStart?: boolean; delayMs?: number; tool?: ToolOf } = {},
): Promise<McpSync | undefined> {
  if (!(await signedInHere(io, copy.sync.mcpFailed))) return undefined;
  const tool = opts.tool ?? (() => undefined);
  const scheduler = new Scheduler(root, io, opts.delayMs ?? SYNC_DELAY_MS, tool);
  if (opts.atStart ?? true) scheduler.start();
  return scheduler;
}

/** `store`, telling `sync` of every write that landed. A failed write tells nothing. */
export function syncingStore(store: CompanyStore, sync: McpSync): CompanyStore {
  return {
    load: (): Promise<LoadResult> => store.load(),
    async apply(change: Change): Promise<string> {
      const id = await store.apply(change);
      sync.written();
      return id;
    },
    async reviewParked(today: string): Promise<string | null> {
      const id = await store.reviewParked(today);
      if (id !== null) sync.written();
      return id;
    },
  };
}
