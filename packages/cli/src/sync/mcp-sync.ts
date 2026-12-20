import type { Change, CompanyStore, LoadResult } from "@upstairs/core/mcp";
import { failureLine, regenerateAfterSync } from "../commands/sync.ts";
import { copy } from "../copy.ts";
import type { Io } from "../io.ts";
import { oneLine } from "../text.ts";
import { credentialsLine, signedInHere } from "./after-write.ts";
import { syncProject, type SyncOutcome } from "./engine.ts";

// `upstairs mcp`'s sync (call 358): when this device is signed in, the server syncs at its start
// and within 5 seconds after a write, one sync per burst of writes. Every line goes to stderr,
// which the tool keeps in its server log: stdout carries only the protocol. A failed sync is one
// line and never fails a tool call; the next write or the next start tries again. Signed out,
// nothing here runs, so the server makes no network call (spec 7.2, decision 145).

/** After a write, the sync waits this long for more writes, so a burst is one sync. */
export const SYNC_DELAY_MS = 1_000;

export type McpSync = {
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
  try {
    const outcome = await syncProject(root, io);
    const line = reason(outcome);
    if (line !== undefined) {
      io.err(failed(line));
      return false;
    }
    if (outcome.kind !== "synced") return true;
    if (outcome.notes > 0) io.err(copy.sync.conflicted(outcome.notes));
    if (outcome.agentsChanged && !(await regenerateAfterSync(root, io, true))) {
      io.err(failed(copy.sync.generatedFailed));
      return false;
    }
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    io.err(failed(oneLine(message)));
    return false;
  }
}

class Scheduler implements McpSync {
  readonly #root: string;
  readonly #io: Io;
  readonly #delayMs: number;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #running: Promise<void> | undefined;
  #dirty = false;

  constructor(root: string, io: Io, delayMs: number) {
    this.#root = root;
    this.#io = io;
    this.#delayMs = delayMs;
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
    this.#running = this.#once().finally(() => {
      this.#running = undefined;
      if (this.#dirty) {
        this.#dirty = false;
        this.#start();
      }
    });
  }

  async #once(): Promise<void> {
    await syncOnce(this.#root, this.#io, copy.sync.mcpFailed);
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
  opts: { atStart?: boolean; delayMs?: number } = {},
): Promise<McpSync | undefined> {
  if (!(await signedInHere(io, copy.sync.mcpFailed))) return undefined;
  const scheduler = new Scheduler(root, io, opts.delayMs ?? SYNC_DELAY_MS);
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
