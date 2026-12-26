import { readdirSync, readFileSync } from "node:fs";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  parseAgent,
  parseCompany,
  parseDecisions,
  parseDesk,
  parseMemory,
  parseParked,
  parsePlan,
  parseRuns,
  renderDecisions,
  renderDesk,
  renderParked,
  type Decision,
  type DeskCard,
  type ParkedIdea,
  type Result,
} from "../../src/index.ts";
import {
  StoreError,
  type CompanyState,
  type CompanyStore,
  type ToolContext,
} from "../../src/mcp/index.ts";

const LUMEN = fileURLToPath(new URL("../fixtures/lumen/", import.meta.url));
const RUNS = fileURLToPath(new URL("../fixtures/runs.md", import.meta.url));

function value<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return result.value;
}

function read<T>(rel: string, parse: (text: string, path: string) => Result<T>): T {
  const path = `upstairs/${rel}`;
  return value(parse(readFileSync(join(LUMEN, path), "utf8"), path));
}

function many<T>(dir: string, parse: (text: string, path: string) => Result<T>): T[] {
  return readdirSync(join(LUMEN, "upstairs", dir))
    .filter((name) => name.endsWith(".md"))
    .sort()
    .map((name) => read(`${dir}/${name}`, parse));
}

/** Lumen as `loadState` reads it from `lumenFolder()`: the core fixture with run A1 added. */
export function lumenState(): CompanyState {
  return {
    company: read("company.md", parseCompany),
    plan: read("plan.md", parsePlan),
    agents: many("agents", parseAgent),
    decisions: read("decisions.md", parseDecisions),
    parked: read("parked.md", parseParked),
    desk: read("desk.md", parseDesk),
    memory: many("memory", parseMemory),
    runs: value(parseRuns(readFileSync(RUNS, "utf8"), "upstairs/runs.md")),
  };
}

const folders: string[] = [];

/** Lists that replace Lumen's in a test: its parked ideas, its desk, its decisions. */
export type LumenOver = { parked?: ParkedIdea[]; desk?: DeskCard[]; decisions?: Decision[] };

/**
 * Copies the Lumen fixture to a new temp folder and adds `upstairs/runs.md`
 * with run A1. `over` replaces parked.md, desk.md or decisions.md, written by the
 * core renderers. Returns the folder that holds `upstairs/`. Remove the folders
 * with `removeLumenFolders` in `afterEach`.
 */
export async function lumenFolder(over: LumenOver = {}): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "upstairs-lumen-"));
  folders.push(root);
  await cp(LUMEN, root, { recursive: true });
  await writeFile(join(root, "upstairs/runs.md"), readFileSync(RUNS, "utf8"));
  if (over.parked) await writeFile(join(root, "upstairs/parked.md"), renderParked(over.parked));
  if (over.desk) await writeFile(join(root, "upstairs/desk.md"), renderDesk(over.desk));
  if (over.decisions)
    await writeFile(join(root, "upstairs/decisions.md"), renderDecisions(over.decisions));
  return root;
}

/** Removes every folder `lumenFolder` made so far. */
export async function removeLumenFolders(): Promise<void> {
  await Promise.all(folders.splice(0).map((d) => rm(d, { recursive: true, force: true })));
}

/**
 * A tool context over `store` on Wednesday 2026-11-11, in the week of Monday
 * 2026-11-09 (Lumen's plan week), for a client named `test-client`.
 */
export function testContext(store: CompanyStore, over: Partial<ToolContext> = {}): ToolContext {
  return {
    store,
    today: () => "2026-11-11",
    thisWeek: () => "2026-11-09",
    source: () => "test-client",
    ...over,
  };
}

/** The StoreError a promise rejects with; any other outcome fails the test. */
export async function refusal(promise: Promise<unknown>): Promise<StoreError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof StoreError) return error;
    throw error;
  }
  throw new Error("expected a StoreError, but the call succeeded");
}
