import {
  assertFolderFormat,
  FOLDER,
  localDate,
  localWeekStart,
  parseParked,
  parsePlan,
  parseRuns,
  WEEKS_FOLDER,
  type Issue,
  type ParkedIdea,
  type Plan,
  type Result,
  type Run,
} from "@upstairs/core";
import { join } from "node:path";
import { copy } from "../copy.ts";
import { deskRoot, readLogOnce, weekPath } from "../folder-write.ts";
import type { Io } from "../io.ts";
import { kindOf } from "../skills.ts";
import { cleanLine } from "../text.ts";
import { addDays, localMidnight } from "../week.ts";
import { openGit, readGit } from "../week-git.ts";
import { noteLines, reportLines, type Against, type Period } from "../week-lines.ts";
import { place, topic, type Topic } from "../week-match.ts";

// `npx upstairs week` (the founder, 2026-12-24): what got built, held against the plan. It reads
// git on this computer, plan.md, parked.md, runs.md and, for `--last`, the kept plan of that
// week; it writes nothing and sends nothing. Without a plan it asks for up to three goals first.

const GOALS_MAX = 3;
const GOAL_CHARS = 200;

/** The time the report is about: `days` holds the dates of its runs, `to` is not part of it. */
type Span = {
  period: Period;
  /** The Monday of a plan's week; undefined for the last 7 days. */
  week: string | undefined;
  running: boolean;
  from: Date;
  to: Date;
};

function weekSpan(week: string, now: Date): Span {
  const c = copy.week.report;
  const [from, to] = [localMidnight(week), localMidnight(addDays(week, 7))];
  const running = now < to;
  return { period: { title: c.title(week, running), mine: c.mine }, week, running, from, to };
}

function lastDays(now: Date): Span {
  const c = copy.week.report;
  const from = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  // A commit of this second is part of it.
  const to = new Date(now.getTime() + 1000);
  const period = { title: c.titleDays, mine: c.mineDays };
  return { period, week: undefined, running: true, from, to };
}

/** Each problem with its file and line. The command changes no file, so it asks for no other step. */
function issueLines(io: Io, issues: readonly Issue[]): void {
  for (const issue of issues) io.err(copy.issue(issue.path, cleanLine(issue.message)));
}

/** A plan file: its plan, `undefined` when it is absent, or the exit code after its issues. */
async function readPlan(
  root: string,
  io: Io,
  name: "plan.md" | `${typeof WEEKS_FOLDER}/${string}.md`,
): Promise<Plan | undefined | number> {
  const text = await readLogOnce(root, io, name);
  if (typeof text !== "string") return text;
  const plan = parsePlan(text, `${FOLDER}/${name}`);
  if (plan.ok) return plan.value;
  issueLines(io, plan.issues);
  return 1;
}

/** The kept plan of a past week, never through a link in the place of the folder. */
async function readKept(root: string, io: Io, week: string): Promise<Plan | undefined | number> {
  const folder = await kindOf(join(root, FOLDER, WEEKS_FOLDER));
  if (folder === "absent") return undefined;
  if (folder === "dir") return readPlan(root, io, `${WEEKS_FOLDER}/${week}.md`);
  io.err(copy.issue(`${FOLDER}/${WEEKS_FOLDER}`, copy.team.notAFile));
  return 1;
}

/** Up to three goals, asked as one list so a paste of three lines is three goals; two rounds. */
async function askGoals(io: Io, question: string): Promise<Topic[] | "none" | "stopped"> {
  const c = copy.week.report;
  for (const ask of [question, c.askAgain]) {
    const lines = await io.askList(ask);
    if (lines === undefined) return "stopped";
    const goals = lines
      .map((line) => Array.from(cleanLine(line)).slice(0, GOAL_CHARS).join(""))
      .filter((line) => line !== "")
      .slice(0, GOALS_MAX);
    if (goals.length > 0) return goals.map((text, i) => topic(c.goalId(i + 1), text));
  }
  return "none";
}

/** A log beside the plan. One that does not read leaves the report without it, and says so. */
async function readBeside<T>(
  root: string,
  io: Io,
  name: "runs.md" | "parked.md",
  parse: (text: string, path: string) => Result<T[]>,
): Promise<{ entries: T[]; ok: boolean }> {
  const text = await readLogOnce(root, io, name);
  let issues: Issue[] = [];
  if (typeof text !== "number") {
    const path = `${FOLDER}/${name}`;
    const read = text === undefined ? { ok: true as const, value: [] } : parse(text, path);
    if (read.ok) return { entries: read.value, ok: true };
    issues = read.issues;
  }
  issueLines(io, issues);
  io.err(copy.week.report.withoutFile(`${FOLDER}/${name}`));
  return { entries: [], ok: false };
}

/** What the week is held against, with its time; or the exit code when the command ends here. */
async function choose(
  root: string,
  io: Io,
  last: boolean,
): Promise<{ span: Span; topics: Topic[]; against: Against; old: boolean } | number> {
  const c = copy.week.report;
  const now = io.now();
  const current = await readPlan(root, io, "plan.md");
  if (typeof current === "number") return current;
  const thisWeek = localWeekStart(now);
  const week = last ? addDays(current?.week_start ?? thisWeek, -7) : current?.week_start;
  if (week !== undefined && week > thisWeek) {
    io.out(c.notStarted(week));
    return 0;
  }
  const plan = last && week !== undefined ? await readKept(root, io, week) : current;
  if (typeof plan === "number") return plan;
  const span = week === undefined ? lastDays(now) : weekSpan(week, now);
  if (plan !== undefined) {
    const topics = plan.items.map((i) => topic(i.id, i.text, i.done));
    return { span, topics, against: "plan", old: !last && plan.week_start < thisWeek };
  }
  if (!io.terminal) {
    io.err(c.noTerminal);
    return 1;
  }
  const goals = await askGoals(io, week === undefined ? c.askDays : c.askWeek(week));
  if (typeof goals === "string") {
    io.out(c.noGoals);
    return goals === "stopped" ? 1 : 0;
  }
  io.out("");
  return { span, topics: goals, against: "goals", old: false };
}

/** `upstairs week [--last]`; the exit code is 1 also when a file beside the plan does not read. */
export async function weekReport(last: boolean, io: Io): Promise<number> {
  const c = copy.week.report;
  const root = await deskRoot(io);
  if (typeof root === "number") return root;
  await assertFolderFormat(root);
  // Before the goals: nobody should type three goals for a refusal.
  const repository = await openGit({ cwd: io.cwd, root, env: io.env });
  if (typeof repository === "string") {
    io.err(c[repository]);
    return 1;
  }
  const chosen = await choose(root, io, last);
  if (typeof chosen === "number") return chosen;
  const { span, topics, against, old } = chosen;
  const git = await readGit(repository, span.from, span.to);
  if (typeof git === "string") {
    io.err(c[git]);
    return 1;
  }
  const runs = await readBeside<Run>(root, io, "runs.md", parseRuns);
  const ideas = await readBeside<ParkedIdea>(root, io, "parked.md", parseParked);
  const [first, end] = [localDate(span.from), localDate(span.to)];
  // A week ends before the midnight `to`; the last 7 days end today.
  const inSpan = (date: string): boolean =>
    date >= first && (span.week === undefined ? date <= end : date < end);
  const placed = place({
    items: topics,
    ideas: ideas.entries,
    changes: git.changes,
    runs: runs.entries.filter((r) => inSpan(r.date)),
  });
  if (old && span.week !== undefined) io.out(copy.status.oldWeek(span.week));
  if (
    placed.total === 0 &&
    !placed.items.some((i) => i.logged.length + i.loggedGuesses.length > 0) &&
    placed.restLogged.length === 0
  ) {
    io.out(span.period.title);
    for (const line of noteLines(git.notes)) io.out(line);
    // Of a very large repository the newest commits can all be later than this week.
    const none = git.notes.includes("truncated") ? c.noneThere : c.quiet(span.week, span.running);
    io.out(git.changes.length > 0 ? c.onlyOwn : none);
  } else {
    const { period } = span;
    const { branches, notes } = git;
    for (const line of reportLines({ period, against, placed, branches, notes })) io.out(line);
  }
  return runs.ok && ideas.ok ? 0 : 1;
}
