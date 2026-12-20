import { ROOM_LETTER, type Agent, type Room } from "../agent.ts";
import type { Company } from "../company.ts";
import { appendDecision, parseDecisions, renderDecisions, type Decision } from "../decisions.ts";
import { addCard, appendToCard, parseDesk, renderDesk, type DeskCard } from "../desk.ts";
import { isSlug } from "../document.ts";
import { FOLDER, loadFolder } from "../folder.ts";
import { appendFact, parseMemory, renderMemory, type MemoryFile } from "../memory.ts";
import { addParked, parseParked, renderParked, type ParkedIdea } from "../parked.ts";
import type { Plan } from "../plan.ts";
import type { Issue, Result } from "../result.ts";
import { addRun, parseRuns, renderRuns, updateRun, type Run } from "../runs.ts";
import {
  BROKEN_FILE_FALLBACK,
  BROKEN_FILE_MESSAGE,
  BUSY_MESSAGE,
  CARD_NOT_FOUND_MESSAGE,
  DESK_FULL_MESSAGE,
  fill,
  RUN_NOT_FOUND_MESSAGE,
} from "./messages.ts";

/**
 * One company as the tools see it. A missing required file or a broken file
 * leaves its key undefined; a missing optional file is an empty list. A
 * broken memory or agent file is left out of its list.
 */
export type CompanyState = {
  company?: Company;
  plan?: Plan;
  agents: Agent[];
  decisions?: Decision[];
  parked?: ParkedIdea[];
  desk?: DeskCard[];
  memory: MemoryFile[];
  runs?: Run[];
};

/** The state and the issues of the files that did not load. */
export type LoadResult = { state: CompanyState; issues: Issue[] };

/** Reads `<root>/upstairs` into a state. */
export async function loadState(root: string): Promise<LoadResult> {
  const { folder, issues } = await loadFolder(root);
  const { agents, memory, ...rest } = folder;
  return { state: { ...rest, agents: agents ?? [], memory: memory ?? [] }, issues };
}

/** One write a tool makes. Each change writes one file. */
export type Change =
  | { kind: "decision"; decision: Omit<Decision, "id"> }
  | { kind: "fact"; topic: string; line: string; date: string }
  | { kind: "parked"; idea: Omit<ParkedIdea, "id" | "status"> }
  | { kind: "card"; room: Room; card: Omit<DeskCard, "code" | "status"> }
  | { kind: "card_block"; code: string; block: string }
  | { kind: "run"; run: Omit<Run, "id"> }
  | { kind: "run_block"; id: string; status: Run["status"]; output?: string; block: string };

/** Where the tools read and write one company. The connection picks the store, never tool input. */
export interface CompanyStore {
  load(): Promise<LoadResult>;
  /**
   * Applies one change and returns what it wrote: the decision id (`D4`), the
   * memory file (`memory/pricing.md`), the idea id (`I2`), the card code
   * (`G08`, or the code given to `card_block`) or the run id.
   */
  apply(change: Change): Promise<string>;
  /**
   * Puts the weekly review card of `parkedReviewCard` (weekly-review.ts) on
   * the desk when one is due on `today` and returns its code, or returns
   * `null`. It reads parked.md and desk.md and writes desk.md as one step:
   * FolderStore does it inside the lock, so two servers put one card. A file
   * that did not load is refused, as `apply` refuses it. Only the frame calls
   * this, before a write tool loads the company.
   */
  reviewParked(today: string): Promise<string | null>;
}

export type StoreErrorCode = "broken_file" | "busy" | "not_found" | "desk_full";

/** A change the store refused. `path` names the file, as issues do: `upstairs/decisions.md`. */
export class StoreError extends Error {
  readonly code: StoreErrorCode;
  readonly path?: string;

  constructor(code: StoreErrorCode, message: string, path?: string) {
    super(message);
    this.name = "StoreError";
    this.code = code;
    this.path = path;
  }
}

/** The refusal for a file that does not parse, with its first issue. */
export function brokenFile(path: string, issues: Issue[]): StoreError {
  const first = issues[0]?.message ?? BROKEN_FILE_FALLBACK;
  return new StoreError(
    "broken_file",
    fill(BROKEN_FILE_MESSAGE, { path, "first issue": first }),
    path,
  );
}

/**
 * What one change does to the one file it writes. Both stores run the same
 * edit, so they number, append and refuse alike. `F` is the value the file
 * holds: a list for a log, one `MemoryFile` for a memory file.
 */
export type Edit<F> = {
  /** The file inside `upstairs/`, as `writeFolderFile` takes it. */
  file: string;
  /** The file as issues name it: `upstairs/decisions.md`. */
  path: string;
  parse(text: string): Result<F>;
  render(value: F): string;
  /** The value in a state: `undefined` when the file did not load, `null` when there is none yet. */
  get(state: CompanyState): F | null | undefined;
  set(state: CompanyState, value: F): CompanyState;
  /** The change on the current value (`null` when there is no file yet), and what `apply` returns. */
  change(current: F | null): { value: F; result: string };
};

/** A file a store reads and writes: an edit without its change. */
export type FileOf<F> = Omit<Edit<F>, "change">;

function logFile<T>(
  file: string,
  parse: (text: string, path: string) => Result<T[]>,
  render: (value: T[]) => string,
  get: (state: CompanyState) => T[] | undefined,
  set: (state: CompanyState, value: T[]) => CompanyState,
): FileOf<T[]> {
  const path = `${FOLDER}/${file}`;
  return { file, path, parse: (text) => parse(text, path), render, get, set };
}

const DECISIONS = logFile(
  "decisions.md",
  parseDecisions,
  renderDecisions,
  (s) => s.decisions,
  (s, decisions) => ({ ...s, decisions }),
);
/** parked.md, which `reviewParked` reads. */
export const PARKED = logFile(
  "parked.md",
  parseParked,
  renderParked,
  (s) => s.parked,
  (s, parked) => ({ ...s, parked }),
);
/** desk.md, which `reviewParked` reads and writes. */
export const DESK = logFile(
  "desk.md",
  parseDesk,
  renderDesk,
  (s) => s.desk,
  (s, desk) => ({ ...s, desk }),
);
const RUNS = logFile(
  "runs.md",
  parseRuns,
  renderRuns,
  (s) => s.runs,
  (s, runs) => ({ ...s, runs }),
);

function byFileName(a: MemoryFile, b: MemoryFile): number {
  const x = `${a.slug}.md`;
  const y = `${b.slug}.md`;
  return x < y ? -1 : x > y ? 1 : 0;
}

function memoryFile(topic: string): FileOf<MemoryFile> {
  // The topic becomes a file name, so it never leaves memory/.
  if (!isSlug(topic)) throw new Error(`memory topic ${topic} is not a slug`);
  const file = `memory/${topic}.md`;
  const path = `${FOLDER}/${file}`;
  return {
    file,
    path,
    parse: (text) => parseMemory(text, path),
    render: renderMemory,
    get: (state) => state.memory.find((m) => m.slug === topic) ?? null,
    // Sorted as loadFolder lists the files.
    set: (state, value) => ({
      ...state,
      memory: [...state.memory.filter((m) => m.slug !== topic), value].sort(byFileName),
    }),
  };
}

/** The value of a core function. A value the file would not take is a caller bug, not a refusal. */
function must<T>(result: Result<T>): T {
  if (result.ok) return result.value;
  throw new Error(result.issues.map((i) => `${i.path}: ${i.message}`).join("; "));
}

function idAt<T>(list: T[], index: number, id: (item: T) => string): string {
  const item = list.at(index);
  if (item === undefined) throw new Error("the change added nothing");
  return id(item);
}

/** A room holds at most this many open cards from assistants (V1 limit, call 196). */
export const DESK_LIMIT = 5;
/** The kinds an assistant puts on the desk. parked_review, budget_paused, replace and connection come from rules. */
export const FROM_ASSISTANTS: ReadonlySet<DeskCard["kind"]> = new Set([
  "decision",
  "approve",
  "review",
]);

/** The open cards from assistants in a room; its letter starts their codes. */
export function openInRoom(desk: readonly DeskCard[], room: Room): number {
  const letter = ROOM_LETTER[room];
  return desk.filter(
    (card) =>
      card.status === "open" && FROM_ASSISTANTS.has(card.kind) && card.code.startsWith(letter),
  ).length;
}

/**
 * The edit of a new card: it goes first on the desk, numbered in its room. A
 * card from an assistant is refused as desk_full when its room holds
 * DESK_LIMIT of them (call 211): the store checks it as it writes, so two
 * servers at once never put a sixth card in a room.
 */
export function cardEdit(change: Extract<Change, { kind: "card" }>): Edit<DeskCard[]> {
  return {
    ...DESK,
    change: (current) => {
      if (
        FROM_ASSISTANTS.has(change.card.kind) &&
        openInRoom(current ?? [], change.room) >= DESK_LIMIT
      ) {
        throw new StoreError(
          "desk_full",
          fill(DESK_FULL_MESSAGE, { room: change.room }),
          DESK.path,
        );
      }
      const value = must(addCard(current ?? [], change.card, change.room));
      return { value, result: idAt(value, 0, (c) => c.code) };
    },
  };
}

/** Builds the edit of a change and hands it to `use`. Throws for a topic that is not a slug. */
export function editFor<R>(change: Change, use: <F>(edit: Edit<F>) => R): R {
  switch (change.kind) {
    case "decision":
      return use({
        ...DECISIONS,
        change: (current) => {
          const value = must(appendDecision(current ?? [], change.decision));
          return { value, result: idAt(value, -1, (d) => d.id) };
        },
      });
    case "fact": {
      const file = memoryFile(change.topic);
      return use({
        ...file,
        change: (current) => ({
          value: appendFact(current ?? undefined, change.topic, change.line, change.date),
          result: file.file,
        }),
      });
    }
    case "parked":
      return use({
        ...PARKED,
        change: (current) => {
          const value = must(addParked(current ?? [], change.idea));
          return { value, result: idAt(value, -1, (p) => p.id) };
        },
      });
    case "card":
      return use(cardEdit(change));
    case "card_block":
      return use({
        ...DESK,
        change: (current) => {
          const cards = current ?? [];
          const card = cards.find((c) => c.code === change.code);
          if (card === undefined) {
            throw new StoreError(
              "not_found",
              fill(CARD_NOT_FOUND_MESSAGE, { code: change.code }),
              DESK.path,
            );
          }
          // A card the founder closed since the tool read it takes no block: busy, as in the
          // database store (call 376), and the next call sees the card closed.
          if (card.status !== "open") throw new StoreError("busy", BUSY_MESSAGE, DESK.path);
          return {
            value: must(appendToCard(cards, change.code, change.block)),
            result: change.code,
          };
        },
      });
    case "run":
      return use({
        ...RUNS,
        change: (current) => {
          const value = must(addRun(current ?? [], change.run));
          return { value, result: idAt(value, -1, (r) => r.id) };
        },
      });
    case "run_block":
      return use({
        ...RUNS,
        change: (current) => {
          const runs = current ?? [];
          if (!runs.some((r) => r.id === change.id)) {
            throw new StoreError(
              "not_found",
              fill(RUN_NOT_FOUND_MESSAGE, { id: change.id }),
              RUNS.path,
            );
          }
          const patch = { status: change.status, output: change.output, block: change.block };
          return { value: must(updateRun(runs, change.id, patch)), result: change.id };
        },
      });
  }
}

/**
 * Runs an edit on the current value of its file. Returns the new text and the
 * value as the file reads it back, so a store keeps what a reload would give.
 * Refuses a value whose text would not read back the same.
 */
export function runEdit<F>(
  edit: Edit<F>,
  current: F | null,
): { text: string; value: F; result: string } {
  const { value, result } = edit.change(current);
  const text = edit.render(value);
  const back = edit.parse(text);
  if (!back.ok || edit.render(back.value) !== text) {
    throw new Error(`${edit.path} would not read back the same after this change`);
  }
  return { text, value: back.value, result };
}
