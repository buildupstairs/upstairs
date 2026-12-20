import { randomBytes } from "node:crypto";
import { open, readFile, rm, stat, utimes, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  assertFolderFormat,
  FOLDER,
  LOCK_FILE,
  STALE_LOCK_MS,
  writeFolderFile,
} from "../folder.ts";
import {
  brokenFile,
  cardEdit,
  DESK,
  editFor,
  loadState,
  PARKED,
  runEdit,
  StoreError,
  type Change,
  type CompanyStore,
  type Edit,
  type FileOf,
  type LoadResult,
} from "./store.ts";
import { BUSY_MESSAGE } from "./messages.ts";
import { parkedReviewCard } from "./weekly-review.ts";

export type FolderStoreOptions = {
  /** How long `apply` waits for the lock before it answers `busy`. */
  lockWaitMs?: number;
  /** A lock whose mtime is older than this is replaced. */
  staleLockMs?: number;
};

const LOCK_WAIT_MS = 2000;
const RETRY_MS = 50;

function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

async function readOptional(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (hasCode(error, "ENOENT")) return undefined;
    throw error;
  }
}

/** Milliseconds since the file's mtime, or `undefined` when there is no file. */
async function ageOf(path: string): Promise<number | undefined> {
  try {
    return Date.now() - (await stat(path)).mtimeMs;
  } catch (error) {
    if (hasCode(error, "ENOENT")) return undefined;
    throw error;
  }
}

/**
 * Creates a lock file with `wx` and returns what it wrote: the pid, the time
 * and a random id, so a release removes only its own lock. Returns
 * `undefined` when the file is there already.
 */
async function createLock(path: string): Promise<string | undefined> {
  const id = randomBytes(8).toString("hex");
  const body = `${JSON.stringify({ pid: process.pid, time: new Date().toISOString(), id })}\n`;
  let handle: FileHandle;
  try {
    handle = await open(path, "wx");
  } catch (error) {
    if (hasCode(error, "EEXIST")) return undefined;
    throw error;
  }
  // The file is ours from here; a lock that cannot be completed goes.
  try {
    await handle.writeFile(body, "utf8");
    await handle.close();
  } catch (error) {
    await handle.close().catch(() => undefined);
    await rm(path, { force: true });
    throw error;
  }
  return body;
}

/**
 * Removes a lock that still holds `body`. A lock with other content belongs
 * to a server that replaced this one as stale, and stays. Never throws: the
 * change has landed or was refused by now, and a failed call here could make
 * the caller apply it twice. A lock left behind turns stale and is replaced.
 */
async function releaseLock(path: string, body: string): Promise<void> {
  try {
    if ((await readFile(path, "utf8")) === body) await rm(path, { force: true });
  } catch {
    // See above: the outcome of the change stands.
  }
}

/**
 * Freshens the lock's mtime, then says whether the lock still holds `body`. In this order a
 * lock replaced between the two steps reads as not owned; a lock another writer holds may get
 * its mtime freshened, which is harmless, since that writer is alive.
 */
async function touchOwnLock(path: string, body: string): Promise<boolean> {
  const now = new Date();
  await utimes(path, now, now).catch(() => undefined);
  return (await readOptional(path)) === body;
}

/** What `withLock` hands its work: the lock it holds. */
export type HeldLock = {
  /**
   * Whether this store still holds the folder's lock, freshened when it does. A sync calls it
   * after its network request and before it writes: a lock another writer judged stale and
   * took in between (a laptop that slept, a process paused) means the sync writes nothing.
   */
  confirm: () => Promise<boolean>;
};

/** A file as a store read it under the lock: its text, undefined when there is none, and its value. */
type Parsed<F> = { text: string | undefined; value: F | null };

type Pause = (path: string) => Promise<void>;

const pauses = new WeakMap<FolderStore, Pause>();

/**
 * For tests only, and not exported from the package: `store` runs `pause`
 * with the file's path (`upstairs/desk.md`) after it parsed the file and
 * before it reads it once more to write it. `undefined` removes the pause.
 */
export function pauseBeforeWrite(store: FolderStore, pause: Pause | undefined): void {
  if (pause === undefined) pauses.delete(store);
  else pauses.set(store, pause);
}

/**
 * A store over the files in `<root>/upstairs`. `apply` holds the lock
 * `upstairs/<LOCK_FILE>` while it reads, parses, changes and writes the one
 * file a change touches, so two servers on one folder never overwrite each
 * other's writes; `reviewParked` holds it while it reads parked.md and
 * desk.md and writes desk.md. Right before a write the store reads the file
 * once more and refuses as busy when it changed. A file that does not parse
 * is refused and keeps its bytes.
 */
export class FolderStore implements CompanyStore {
  readonly root: string;
  readonly #lockWaitMs: number;
  readonly #staleLockMs: number;

  constructor(root: string, opts: FolderStoreOptions = {}) {
    this.root = root;
    this.#lockWaitMs = opts.lockWaitMs ?? LOCK_WAIT_MS;
    this.#staleLockMs = opts.staleLockMs ?? STALE_LOCK_MS;
  }

  load(): Promise<LoadResult> {
    return loadState(this.root);
  }

  async apply(change: Change): Promise<string> {
    return editFor(change, (edit) => this.#write(edit));
  }

  async reviewParked(today: string): Promise<string | null> {
    return this.#locked(async () => {
      const parked = await this.#read(PARKED);
      const desk = await this.#read(DESK);
      const change = parkedReviewCard(parked.value ?? [], desk.value ?? [], today);
      if (change === undefined) return null;
      return this.#commit(cardEdit(change), desk);
    });
  }

  /**
   * Runs `work` while this store holds the folder's lock, for a sync round (Task A5): it reads
   * the files, talks to the server, writes the files and saves its base before it lets go, so a
   * tool call waits for it and never writes between. While the work runs, the lock's mtime is
   * renewed every third of the stale age, while the lock is still this store's, so a sync that
   * waits on the network keeps its lock. The work gets `confirm`, to check the lock is still its
   * own right before it writes.
   */
  async withLock<R>(work: (lock: HeldLock) => Promise<R>): Promise<R> {
    return this.#locked(work, true);
  }

  async #write<F>(edit: Edit<F>): Promise<string> {
    return this.#locked(async () => this.#commit(edit, await this.#read(edit)));
  }

  /** Reads and parses a file under the lock. A file that does not parse is refused. */
  async #read<F>(file: FileOf<F>): Promise<Parsed<F>> {
    const text = await readOptional(join(this.root, file.path));
    if (text === undefined) return { text, value: null };
    const parsed = file.parse(text);
    if (!parsed.ok) throw brokenFile(file.path, parsed.issues);
    return { text, value: parsed.value };
  }

  /**
   * Runs the edit on the file as `#read` gave it and writes the file. Right
   * before the write it reads the file once more: a text that differs from
   * the one it parsed means someone wrote the file in between, such as a
   * server that replaced this store's lock as stale while it was paused, or
   * the founder saving the file by hand. Then the change is refused as busy
   * and the file keeps the other text.
   */
  async #commit<F>(edit: Edit<F>, read: Parsed<F>): Promise<string> {
    const next = runEdit(edit, read.value);
    await pauses.get(this)?.(edit.path);
    if ((await readOptional(join(this.root, edit.path))) !== read.text) {
      throw new StoreError("busy", BUSY_MESSAGE, edit.path);
    }
    await writeFolderFile(this.root, edit.file, next.text);
    return next.result;
  }

  async #locked<R>(work: (lock: HeldLock) => Promise<R>, renew = false): Promise<R> {
    await assertFolderFormat(this.root);
    const lock = join(this.root, FOLDER, LOCK_FILE);
    const body = await this.#acquire(lock);
    const timer = renew
      ? setInterval(
          () => {
            touchOwnLock(lock, body).catch(() => undefined);
          },
          Math.max(10, Math.floor(this.#staleLockMs / 3)),
        )
      : undefined;
    try {
      return await work({ confirm: () => touchOwnLock(lock, body) });
    } finally {
      clearInterval(timer);
      await releaseLock(lock, body);
    }
  }

  /** Takes the lock, trying every RETRY_MS until lockWaitMs has passed. */
  async #acquire(lock: string): Promise<string> {
    const deadline = Date.now() + this.#lockWaitMs;
    for (;;) {
      const body = await createLock(lock);
      if (body !== undefined) return body;
      if (await this.#clearStale(lock)) {
        const again = await createLock(lock);
        if (again !== undefined) return again;
      }
      if (Date.now() >= deadline) {
        throw new StoreError("busy", BUSY_MESSAGE, `${FOLDER}/${LOCK_FILE}`);
      }
      await sleep(RETRY_MS);
    }
  }

  /**
   * Removes the lock when it is stale, and says whether the lock is gone.
   * Only one process replaces a stale lock: it holds `<LOCK_FILE>.break`
   * while it checks the age once more and removes the lock. Without it, two
   * waiters could both find the stale lock, and the slower one would remove
   * the lock the faster one had taken in between.
   */
  async #clearStale(lock: string): Promise<boolean> {
    const age = await ageOf(lock);
    if (age === undefined) return true;
    if (age <= this.#staleLockMs) return false;
    const breaker = `${lock}.break`;
    const body = await createLock(breaker);
    if (body === undefined) {
      // Another process is replacing the lock, or it stopped while it did.
      const breakerAge = await ageOf(breaker);
      if (breakerAge !== undefined && breakerAge > this.#staleLockMs) {
        await rm(breaker, { force: true });
      }
      return false;
    }
    try {
      const again = await ageOf(lock);
      if (again === undefined) return true;
      if (again <= this.#staleLockMs) return false;
      await rm(lock, { force: true });
      return true;
    } finally {
      await releaseLock(breaker, body);
    }
  }
}
