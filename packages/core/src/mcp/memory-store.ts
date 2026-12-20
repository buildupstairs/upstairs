import {
  brokenFile,
  DESK,
  editFor,
  PARKED,
  runEdit,
  type Change,
  type CompanyState,
  type CompanyStore,
  type LoadResult,
} from "./store.ts";
import { parkedReviewCard } from "./weekly-review.ts";

/**
 * A store over a state in memory, for tests and the remote handler. A change
 * runs the same edit as in FolderStore and keeps the value as the file would
 * read it back, so both stores give the same state. A key left undefined
 * counts as a file that did not load, and a change to it is refused.
 */
export class MemoryStore implements CompanyStore {
  #state: CompanyState;

  constructor(state: CompanyState) {
    this.#state = structuredClone(state);
  }

  async load(): Promise<LoadResult> {
    return { state: this.snapshot(), issues: [] };
  }

  async apply(change: Change): Promise<string> {
    return this.#apply(change);
  }

  async reviewParked(today: string): Promise<string | null> {
    // Reads and writes without an await, so two reviews in one process put one card.
    const parked = PARKED.get(this.#state);
    if (parked === undefined) throw brokenFile(PARKED.path, []);
    const desk = DESK.get(this.#state);
    if (desk === undefined) throw brokenFile(DESK.path, []);
    const change = parkedReviewCard(parked ?? [], desk ?? [], today);
    return change === undefined ? null : this.#apply(change);
  }

  /** A copy of the state; changing it leaves the store as it is. */
  snapshot(): CompanyState {
    return structuredClone(this.#state);
  }

  /** Runs without an await, so two calls in one process never interleave. */
  #apply(change: Change): string {
    return editFor(change, (edit) => {
      const current = edit.get(this.#state);
      if (current === undefined) throw brokenFile(edit.path, []);
      const { value, result } = runEdit(edit, current);
      this.#state = edit.set(this.#state, value);
      return result;
    });
  }
}
