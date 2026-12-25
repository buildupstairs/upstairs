import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  decisionStatus,
  PLAN_TOOLS,
  FOLDER,
  loadFolder,
  parseSyncFile,
  reportedDone,
  SYNC_DIR,
  SYNC_FILE,
  type CompanyFolder,
  type DeskCard,
} from "@upstairs/core";
import { copy } from "../copy.ts";
import { expectedFiles, roleTitle } from "../generate.ts";
import type { Io } from "../io.ts";
import { findRoot } from "../root.ts";
import { kindOf } from "../skills.ts";
import { oneLine } from "../text.ts";
import { planReach, reachLines } from "../tools.ts";
import { localWeekStart } from "../week.ts";
import { folderProblem, noArguments } from "./doctor.ts";

/** The open card with the latest date; on a tie the one higher up in desk.md (newest first). */
function newest(open: DeskCard[]): DeskCard | undefined {
  let found: DeskCard | undefined;
  for (const card of open) if (found === undefined || card.date > found.date) found = card;
  return found;
}

/**
 * Which tools read the plan from AGENTS.md (week-2 plan, Task 3). Nothing when the files in
 * upstairs/ have issues (doctor names them) or when the check fails for any reason, as status
 * must still show the rest.
 */
async function toolLines(root: string, io: Io): Promise<string[]> {
  try {
    const { section } = await expectedFiles(root);
    return reachLines(await planReach(root, io.env, section));
  } catch {
    return [];
  }
}

function weekLines(folder: Partial<CompanyFolder>, io: Io): string[] {
  const s = copy.status;
  const lines: string[] = [];
  const { company, plan } = folder;
  if (company !== undefined) {
    const floor = copy.floors[company.stage - 1] ?? "";
    lines.push(s.company(oneLine(company.name), company.stage, floor));
  }
  if (plan !== undefined) {
    // week_start is a validated YYYY-MM-DD date, so the strings compare as dates.
    // A plan for a later week is the week the founder planned ahead.
    const earlier = plan.week_start < localWeekStart(io.now());
    lines.push(earlier ? s.oldWeek(plan.week_start) : s.week(plan.week_start));
    if (plan.items.length === 0) lines.push(s.noItems);
    for (const item of plan.items) lines.push(s.item(item.done, item.id, oneLine(item.text)));
    // Each tool's part of the plan (option A): open items only, in PLAN_TOOLS' order.
    const parts = PLAN_TOOLS.flatMap((tool) => {
      const ids = plan.items.filter((i) => !i.done && i.tool === tool).map((i) => oneLine(i.id));
      return ids.length === 0 ? [] : [[tool, ids] as const];
    });
    if (parts.length > 0) lines.push(s.parts(parts));
  }
  return lines;
}

function teamLines(folder: Partial<CompanyFolder>): string[] {
  const s = copy.status;
  const agents = folder.agents;
  if (agents === undefined) return [];
  if (agents.length === 0) return [s.noTeam];
  return [
    s.teamHeading,
    ...agents.map((a) => s.member(oneLine(a.name), oneLine(roleTitle(a.role)), oneLine(a.goal))),
  ];
}

function deskLines(folder: Partial<CompanyFolder>): string[] {
  const s = copy.status;
  const lines: string[] = [];
  if (folder.desk !== undefined) {
    const open = folder.desk.filter((c) => c.status === "open");
    const card = newest(open);
    lines.push(card === undefined ? s.noDesk : s.desk(open.length, card.code, oneLine(card.title)));
  }
  if (folder.parked !== undefined) {
    const open = folder.parked.filter((p) => p.status === "open").length;
    lines.push(open === 0 ? s.noParked : s.parked(open));
  }
  return lines;
}

/** The most reported decisions the list shows, and the most characters of each. */
const WAITS_MAX = 10;
const WAITS_CHARS = 160;

/**
 * What a tool reported and the founder has not answered, each kind with its command: the
 * decisions, the latest in the log first, and the open items a run finished.
 */
function waitsLines(folder: Partial<CompanyFolder>): string[] {
  const s = copy.status;
  let isCut = false;
  const cut = (text: string): string => {
    const chars = Array.from(oneLine(text));
    if (chars.length <= WAITS_CHARS) return chars.join("");
    isCut = true;
    return `${chars.slice(0, WAITS_CHARS).join("").trimEnd()}…`;
  };
  const decisions = (folder.decisions ?? [])
    .filter((d) => decisionStatus(d) === "reported")
    .reverse();
  const lines = decisions
    .slice(0, WAITS_MAX)
    .map((d) => s.waitsDecision(d.id, d.date, oneLine(d.source), cut(d.text)));
  const [first] = decisions;
  if (decisions.length > WAITS_MAX) lines.push(s.waitsMore(decisions.length - WAITS_MAX));
  if (first !== undefined) lines.push(s.waitsHow(first.id));
  if (folder.plan !== undefined) {
    for (const { item } of reportedDone(folder.plan, folder.runs ?? [])) {
      lines.push(s.waitsItem(item.id, cut(item.text)), s.waitsItemHow(item.id));
    }
  }
  if (isCut) lines.push(s.waitsCut);
  return lines.length === 0 ? [] : [s.waitsHeading, ...lines];
}

/**
 * The last sync of this machine and the conflict notes it wrote (call 354), from
 * `.upstairs/sync.json`, in local time. Nothing before a first sync, or when the file does not
 * read: a Free founder sees no line about sync.
 */
async function syncLines(root: string): Promise<string[]> {
  let text: string;
  try {
    text = await readFile(join(root, SYNC_DIR, SYNC_FILE), "utf8");
  } catch {
    return [];
  }
  const read = parseSyncFile(text);
  if (!read.ok) return [];
  const at = new Date(read.value.synced_at);
  const two = (n: number): string => String(n).padStart(2, "0");
  const date = `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
  const time = `${two(at.getHours())}:${two(at.getMinutes())}`;
  const s = copy.status;
  const notes = read.value.notes ?? 0;
  return notes > 0 ? [s.lastSync(date, time), s.syncNotes(notes)] : [s.lastSync(date, time)];
}

/**
 * `upstairs status`: prints the company and its floor, the week's plan and
 * which tools read it from AGENTS.md, what waits for the founder's yes, the team, the open desk cards, the open parked ideas and, after a sync, the
 * last sync and its conflict notes. Reads only; never
 * writes. Returns 1 when there is no company yet or a file has issues, and
 * still prints what it could read.
 */
export async function status(args: string[], io: Io): Promise<number> {
  const done = noArguments("status", copy.status.usage, args, io);
  if (done !== undefined) return done;

  const root = (await findRoot(io.cwd)) ?? resolve(io.cwd);
  const problem = await folderProblem(root);
  if (problem !== undefined) {
    io.err(problem.kind === "absent" ? copy.team.noFolder : copy.status.notAFolder(problem.path));
    return 1;
  }
  if ((await kindOf(join(root, FOLDER, "company.md"))) === "absent") {
    io.err(copy.noCompany);
    return 1;
  }

  const { folder, issues } = await loadFolder(root);
  for (const issue of issues) io.err(copy.issue(issue.path, oneLine(issue.message)));
  const week = weekLines(folder, io);
  if (folder.plan !== undefined && issues.length === 0) week.push(...(await toolLines(root, io)));
  const sections = [
    week,
    waitsLines(folder),
    teamLines(folder),
    deskLines(folder),
    await syncLines(root),
  ];
  for (const [i, lines] of sections.filter((l) => l.length > 0).entries()) {
    if (i > 0) io.out("");
    for (const line of lines) io.out(line);
  }
  if (issues.length > 0) {
    io.err(copy.status.issues);
    return 1;
  }
  return 0;
}
