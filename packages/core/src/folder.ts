import { randomBytes } from "node:crypto";
import { lstat, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseAgent, renderAgent, type Agent } from "./agent.ts";
import { boundIssues } from "./bounds.ts";
import { parseCompany, renderCompany, type Company } from "./company.ts";
import { parseDecisions, renderDecisions, type Decision } from "./decisions.ts";
import { parseDesk, renderDesk, type DeskCard } from "./desk.ts";
import { isSlug } from "./document.ts";
import { parseMemory, renderMemory, type MemoryFile } from "./memory.ts";
import { parseParked, renderParked, type ParkedIdea } from "./parked.ts";
import { parsePlan, renderPlan, type Plan } from "./plan.ts";
import type { Issue, Result } from "./result.ts";
import { parseRuns, renderRuns, type Run } from "./runs.ts";
import { CONFLICTS_FILE, parseConflicts } from "./sync-conflicts.ts";

export type CompanyFolder = {
  company: Company;
  plan: Plan;
  decisions: Decision[];
  parked: ParkedIdea[];
  desk: DeskCard[];
  memory: MemoryFile[];
  agents: Agent[];
  runs: Run[];
};

export const FOLDER = "upstairs";

/** The folder inside `upstairs/` with the plans of past weeks, `<Monday>.md` each. Local: no sync. */
export const WEEKS_FOLDER = "weeks";

/** The write lock inside `upstairs/`. A store holds it while it changes one file. */
export const LOCK_FILE = ".upstairs-lock";

/** A lock older than this was left by a server that stopped; the next write replaces it. */
export const STALE_LOCK_MS = 10_000;

/** The folder format this code reads and writes; a folder with a higher number is too new. */
// Stays 1 until plan_items can hold done_when and mode (rc Task 2): a folder at format 2 would
// carry plan item fields that sync and the cloud runs cannot keep yet.
export const FOLDER_FORMAT = 1;

/** The marker file inside `upstairs/` that holds the format number. A folder without it is format 1. */
export const FORMAT_FILE = ".upstairs-format";

/** `loadFolder` found a format number above `FOLDER_FORMAT`: a newer version wrote the folder. */
export class FolderFormatTooNew extends Error {
  readonly format: number;
  constructor(format: number) {
    super(`the upstairs folder has format ${format}; this version reads up to ${FOLDER_FORMAT}`);
    this.name = "FolderFormatTooNew";
    this.format = format;
  }
}

/**
 * Throws FolderFormatTooNew when `upstairs/.upstairs-format` names a number above
 * FOLDER_FORMAT. Every write goes through this check, so an older version never rewrites a
 * newer folder. A missing or unreadable marker passes (loadFolder reports the latter).
 */
export async function assertFolderFormat(root: string): Promise<void> {
  const text = (await readOptional(root, `${FOLDER}/${FORMAT_FILE}`))?.trim();
  if (text !== undefined && /^\d{1,6}$/.test(text) && Number(text) > FOLDER_FORMAT) {
    throw new FolderFormatTooNew(Number(text));
  }
}

/** The issue message `loadFolder` gives a required file that is not there; callers match on it. */
export const MISSING_FILE = "file is missing";

function isNotFound(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

async function readOptional(root: string, rel: string): Promise<string | undefined> {
  try {
    return await readFile(join(root, rel), "utf8");
  } catch (error) {
    if (isNotFound(error)) return undefined;
    throw error;
  }
}

async function markdownNames(root: string, rel: string): Promise<string[]> {
  try {
    const entries = await readdir(join(root, rel), { withFileTypes: true });
    return entries
      .filter((e) => e.isFile() && !e.name.startsWith(".") && e.name.endsWith(".md"))
      .map((e) => e.name)
      .sort();
  } catch (error) {
    if (isNotFound(error)) return [];
    throw error;
  }
}

export async function loadFolder(
  root: string,
): Promise<{ folder: Partial<CompanyFolder>; issues: Issue[] }> {
  const folder: Partial<CompanyFolder> = {};
  const issues: Issue[] = [];

  await assertFolderFormat(root);
  const marker = await readOptional(root, `${FOLDER}/${FORMAT_FILE}`);
  if (marker !== undefined) {
    const text = marker.trim();
    if (!/^\d{1,6}$/.test(text)) {
      issues.push({ path: `${FOLDER}/${FORMAT_FILE}`, message: "format is not a number" });
    }
  }

  async function one<T>(
    name: string,
    required: boolean,
    parse: (text: string, path: string) => Result<T>,
  ): Promise<T | undefined> {
    const path = `${FOLDER}/${name}`;
    const text = await readOptional(root, path);
    if (text === undefined) {
      if (required) issues.push({ path, message: MISSING_FILE });
      return undefined;
    }
    const result = parse(text, path);
    if (result.ok) return result.value;
    issues.push(...result.issues);
    return undefined;
  }

  async function many<T>(
    dir: string,
    parse: (text: string, path: string) => Result<T>,
  ): Promise<T[]> {
    const out: T[] = [];
    for (const name of await markdownNames(root, `${FOLDER}/${dir}`)) {
      const value = await one(`${dir}/${name}`, true, parse);
      if (value !== undefined) out.push(value);
    }
    return out;
  }

  const company = await one("company.md", true, parseCompany);
  if (company) folder.company = company;
  const plan = await one("plan.md", true, parsePlan);
  if (plan) folder.plan = plan;
  const decisions = await one("decisions.md", false, parseDecisions);
  if (decisions) folder.decisions = decisions;
  const parked = await one("parked.md", false, parseParked);
  if (parked) folder.parked = parked;
  const desk = await one("desk.md", false, parseDesk);
  if (desk) folder.desk = desk;
  const runs = await one("runs.md", false, parseRuns);
  if (runs) folder.runs = runs;
  folder.memory = await many("memory", parseMemory);
  folder.agents = await many("agents", parseAgent);
  // A missing optional file is an empty list, a broken one stays absent.
  if ((await readOptional(root, `${FOLDER}/decisions.md`)) === undefined) folder.decisions = [];
  if ((await readOptional(root, `${FOLDER}/parked.md`)) === undefined) folder.parked = [];
  if ((await readOptional(root, `${FOLDER}/desk.md`)) === undefined) folder.desk = [];
  if ((await readOptional(root, `${FOLDER}/runs.md`)) === undefined) folder.runs = [];
  return { folder, issues };
}

/** What stands at `upstairs/weeks`, never followed when it is a link. */
async function weeksKind(root: string): Promise<"absent" | "folder" | "other"> {
  try {
    const found = await lstat(join(root, FOLDER, WEEKS_FOLDER));
    return found.isDirectory() ? "folder" : "other";
  } catch (error) {
    if (isNotFound(error)) return "absent";
    throw error;
  }
}

/**
 * The ids of the plan items in the kept weeks (`upstairs week new`). A file there that is no plan
 * is the founder's own and says nothing about an item; without the folder there are none.
 */
export async function keptItemIds(root: string): Promise<Set<string>> {
  const ids = new Set<string>();
  if ((await weeksKind(root)) !== "folder") return ids;
  for (const name of await markdownNames(root, `${FOLDER}/${WEEKS_FOLDER}`)) {
    const path = `${FOLDER}/${WEEKS_FOLDER}/${name}`;
    const plan = parsePlan((await readOptional(root, path)) ?? "", path);
    if (plan.ok) for (const item of plan.value.items) ids.add(item.id);
  }
  return ids;
}

/**
 * The issues of `upstairs/`: the files that do not load, the plan items and
 * open cards that name what is not there, the fields over the database's bounds
 * (call 356), and a sync conflict log that does not read, when there is one.
 */
export async function validateFolder(root: string): Promise<Issue[]> {
  const { folder, issues } = await loadFolder(root);
  const found = [...issues];
  if ((await weeksKind(root)) === "other") {
    found.push({
      path: `${FOLDER}/${WEEKS_FOLDER}`,
      message: "must be a folder, not a file or a link",
    });
  }
  if (folder.plan && folder.agents) {
    const slugs = new Set(folder.agents.map((a) => a.slug));
    for (const item of folder.plan.items) {
      if (item.agent !== undefined && !slugs.has(item.agent)) {
        found.push({
          path: `${FOLDER}/plan.md`,
          message: `${item.id}: agent ${item.agent} has no file in ${FOLDER}/agents`,
        });
      }
    }
  }
  if (folder.plan && folder.desk) {
    const ids = new Set(folder.plan.items.map((i) => i.id));
    // A closed card is history: its item stayed in the week it was done in. An open card's item
    // may have stayed there too, done before its card was answered.
    const missing = folder.desk.filter(
      (c) => c.status === "open" && c.plan_item !== undefined && !ids.has(c.plan_item),
    );
    const kept = missing.length === 0 ? ids : await keptItemIds(root);
    for (const { code, plan_item } of missing) {
      if (plan_item === undefined || kept.has(plan_item)) continue;
      found.push({
        path: `${FOLDER}/desk.md`,
        message: `${code}: plan item ${plan_item} is not in plan.md`,
      });
    }
  }
  found.push(...boundIssues(folder));
  // The conflict log is optional and local (call 354): no part of the company.
  const conflicts = await readOptional(root, `${FOLDER}/${CONFLICTS_FILE}`);
  if (conflicts !== undefined) {
    const read = parseConflicts(conflicts, `${FOLDER}/${CONFLICTS_FILE}`);
    if (!read.ok) found.push(...read.issues);
  }
  return found;
}

/** Writes one file inside `<root>/upstairs`; `relPath` is relative to that folder. */
export async function writeFolderFile(root: string, relPath: string, text: string): Promise<void> {
  await assertFolderFormat(root);
  const base = resolve(root, FOLDER);
  const target = resolve(base, relPath);
  const rel = relative(base, target);
  if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error(`${relPath} is outside the ${FOLDER} folder`);
  }
  await mkdir(dirname(target), { recursive: true });
  const temp = await writeTemp(target, text);
  try {
    await rename(temp, target);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}

function hasErrorCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

/**
 * Writes `text` to a new temp file next to `target` and returns its path. The
 * name holds the pid and 8 random hex characters, and the file is opened with
 * `wx`, so the write never goes through a file or symlink that is there
 * already. On EEXIST it tries once more with a new name; a file that was
 * there is not ours, so it stays.
 */
async function writeTemp(target: string, text: string): Promise<string> {
  for (let attempt = 1; ; attempt++) {
    const temp = `${target}.tmp-${process.pid}-${randomBytes(4).toString("hex")}`;
    try {
      await writeFile(temp, text, { encoding: "utf8", flag: "wx" });
      return temp;
    } catch (error) {
      const taken = hasErrorCode(error, "EEXIST");
      if (taken && attempt < 2) continue;
      if (!taken) await rm(temp, { force: true });
      throw error;
    }
  }
}

export async function saveFolder(root: string, folder: CompanyFolder): Promise<void> {
  await assertFolderFormat(root);
  for (const agent of folder.agents) {
    if (!isSlug(agent.slug)) throw new Error(`agent slug ${agent.slug} is not a slug`);
  }
  for (const file of folder.memory) {
    if (!isSlug(file.slug)) throw new Error(`memory slug ${file.slug} is not a slug`);
  }
  const write = async (name: string, text: string): Promise<void> => {
    if ((await readOptional(root, `${FOLDER}/${name}`)) === text) return;
    await writeFolderFile(root, name, text);
  };
  await write(FORMAT_FILE, `${FOLDER_FORMAT}\n`);
  await write("company.md", renderCompany(folder.company));
  await write("plan.md", renderPlan(folder.plan));
  await write("decisions.md", renderDecisions(folder.decisions));
  await write("parked.md", renderParked(folder.parked));
  await write("desk.md", renderDesk(folder.desk));
  if (folder.runs.length > 0 || (await readOptional(root, `${FOLDER}/runs.md`)) !== undefined) {
    await write("runs.md", renderRuns(folder.runs));
  }
  for (const agent of folder.agents) {
    await write(`agents/${agent.slug}.md`, renderAgent(agent));
  }
  for (const file of folder.memory) {
    await write(`memory/${file.slug}.md`, renderMemory(file));
  }
}
