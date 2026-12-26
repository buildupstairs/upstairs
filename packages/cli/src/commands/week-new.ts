import {
  addItem,
  assertFolderFormat,
  localWeekStart,
  newWeek,
  parseDesk,
  parseParked,
  parsePlan,
  renderPlan,
  sameValue,
  type ParkedIdea,
  type Plan,
} from "@upstairs/core";
import { isYes } from "../ask.ts";
import { copy } from "../copy.ts";
import { readCredentials, serverOrigin, signIns } from "../credentials.ts";
import {
  deskRoot,
  editLogs,
  isUtf8Log,
  keptWeek,
  logValue,
  printIssues,
  readLogOnce,
  refused,
  rendered,
  stamp,
  takenItemIds,
  weekPath,
  weekReachedDesk,
  withIssues,
  type JournalChange,
  type LogTexts,
  type Work,
} from "../folder-write.ts";
import type { Io } from "../io.ts";
import { folderOwner } from "../sync/bound.ts";
import { ownDesk } from "../sync/own-desk.ts";
import { oneLine } from "../text.ts";
import { newWeekStart } from "../week.ts";
import { ideasText, ITEM_MAX, itemText, oldestFirst, replaced } from "./parked.ts";

// `npx upstairs week new` (the founder, 2026-12-24): the open items of plan.md move into a new
// week, with the parked ideas and the priorities he adds, and the old plan.md stays byte for byte
// as upstairs/weeks/<its Monday>.md. It shows what will happen, asks, shows the whole week and
// takes one yes for all of it; nothing is written before that yes. The plan is the founder's, so
// it runs only in a terminal, as `upstairs decide` does. `upstairs desk undo` takes the whole step
// back until it reaches the Desk. A folder that syncs does so before the plan is read and again
// after the yes, so the week starts from the Desk's plan and never over an edit made there. The week files stay on this computer's side: no sync sends them.

/** plan.md and the ideas as the founder saw them. */
type Seen = {
  text: string;
  plan: Plan;
  ideas: ParkedIdea[];
  /** The open cards of the done items, which stay in the old week. */
  openCards: string[];
  /** The numbers no new item gets (takenItemIds). */
  taken: string[];
};
/** What he answered. */
type Answers = { ideas: ParkedIdea[]; goal: string | undefined; priorities: string[] };

/** Typed text as one line of the plan: no control characters, at most ITEM_MAX characters. */
const typedLine = (text: string): string =>
  Array.from(oneLine(text)).slice(0, ITEM_MAX).join("").trim();

/** Reads plan.md and parked.md, or gives the exit code after the lines that say why not. */
async function read(root: string, io: Io): Promise<Seen | number> {
  // Checked by every write too, but the founder must not answer five questions for a refusal.
  await assertFolderFormat(root);
  const text = await readLogOnce(root, io, "plan.md");
  if (typeof text === "number") return text;
  if (text === undefined) {
    io.err(copy.week.noPlan);
    return 1;
  }
  if (!(await isUtf8Log(root, "plan.md"))) {
    io.err(copy.week.notUtf8);
    return 1;
  }
  const parkedText = await readLogOnce(root, io, "parked.md");
  if (typeof parkedText === "number") return parkedText;
  const deskText = await readLogOnce(root, io, "desk.md");
  if (typeof deskText === "number") return deskText;
  const plan = parsePlan(text, "upstairs/plan.md");
  const parked = logValue(parkedText, "parked.md", parseParked, []);
  if (!plan.ok || !parked.ok) {
    printIssues(io, [...(plan.ok ? [] : plan.issues), ...(parked.ok ? [] : parked.issues)]);
    return 1;
  }
  // A desk.md that does not read is doctor's to name: the new week does not write it.
  const desk = logValue(deskText, "desk.md", parseDesk, []);
  const done = new Set(plan.value.items.filter((i) => i.done).map((i) => i.id));
  const openCards = (desk.ok ? desk.value : [])
    .filter((c) => c.status === "open" && c.plan_item !== undefined && done.has(c.plan_item))
    .map((c) => c.code);
  const taken = await takenItemIds(root, deskText);
  return { text, plan: plan.value, ideas: parked.value, openCards, taken };
}

/** Why the old plan cannot be kept as its week's file, or undefined when it can. */
async function keepProblem(root: string, seen: Seen): Promise<string | undefined> {
  const { week_start: from } = seen.plan;
  const kept = await keptWeek(root, from, seen.text);
  if (kept === "differs") return copy.week.keptDiffers(weekPath(from));
  return typeof kept === "object" ? copy.week.notAFile(kept.notAFile) : undefined;
}

/**
 * Syncs a folder that has a Desk, so what is read next is the Desk's plan of now. `local` when
 * sync is not open for the account (its plan ended): the founder goes on with his files, as when
 * he is signed out. `failed` for anything else that did not go through. Both say why.
 */
async function syncNow(root: string, io: Io): Promise<"done" | "local" | "failed"> {
  const own = await ownDesk(root, io);
  if (own.kind === "refused") io.err(own.line);
  else {
    // Loaded only now: the engine reaches the network and core's MCP module.
    const { syncFilesIfOpen } = await import("../sync/mcp-sync.ts");
    const end = await syncFilesIfOpen(root, io, (reason) => reason);
    if (end === "done") return "done";
    if (end === "not_open") {
      io.out(copy.week.notOpen);
      return "local";
    }
  }
  io.err(copy.week.noSync);
  return "failed";
}

/**
 * Whether the new week goes to a Desk. Not from a folder that never synced here, nor from a device
 * that is signed out, where a founder without sync works on his files alone, as `parked` and
 * `done` let him; a line says what such a plan can miss.
 */
async function hasDesk(root: string, io: Io): Promise<boolean> {
  const origin = serverOrigin(io.env);
  const read = await readCredentials(io.env);
  const signedIn = read.ok && origin !== undefined && signIns(read, origin).length > 0;
  if ((await folderOwner(root)).kind === "none") {
    if (signedIn) io.out(copy.week.neverSynced);
    return false;
  }
  // A credentials file or an address that does not work is the sync's to refuse.
  if (signedIn || !read.ok || origin === undefined) return true;
  io.out(copy.week.signedOut);
  return false;
}

/**
 * The plan a new week can start from, or the exit code after the lines that say why there is none:
 * it is there already, its files do not read, or the old plan cannot be kept.
 */
async function startable(root: string, io: Io, to: string): Promise<Seen | number> {
  const c = copy.week;
  const seen = await read(root, io);
  if (typeof seen === "number") return seen;
  const from = seen.plan.week_start;
  if (from >= to) {
    io.out(c.already(from));
    // Only from Monday to Thursday is this week's own plan the newest one it could start.
    if (from === to && from === localWeekStart(io.now())) io.out(c.fromFriday);
    return 0;
  }
  const problem = await keepProblem(root, seen);
  if (problem === undefined) return seen;
  io.err(problem);
  return 1;
}

function preview(io: Io, { plan, openCards }: Seen, to: string, syncs: boolean): void {
  const c = copy.week;
  const from = plan.week_start;
  const open = plan.items.filter((i) => !i.done);
  const done = plan.items.filter((i) => i.done).map((i) => i.id);
  io.out(open.length === 0 ? c.nothingOpen(from, to) : c.moves(from, to));
  for (const item of open) io.out(c.item(item.id, oneLine(item.text)));
  if (done.length > 0) io.out(c.staysDone(done));
  if (openCards.length > 0) io.out(c.openCards(openCards));
  if (plan.notes.trim() !== "") io.out(c.notesMove);
  io.out(c.keeps(weekPath(from)));
  if (syncs) io.out(c.syncs);
  io.out(c.untilYes);
  io.out("");
}

/** The founder's answers, or undefined when he stopped at a question. */
async function askAll(io: Io, seen: Seen): Promise<Answers | undefined> {
  const c = copy.week;
  const open = seen.ideas.filter((i) => i.status === "open").sort(oldestFirst);
  const ideas: ParkedIdea[] = [];
  if (open.length > 0) io.out(c.ideas);
  for (const idea of open) {
    io.out(copy.parked.line(idea.id, idea.date, oneLine(idea.text), oneLine(idea.reason)));
    const answer = await io.askOrStop(c.askIdea(idea.id));
    if (answer === undefined) return undefined;
    if (isYes(answer)) ideas.push(idea);
  }
  if (open.length > 0) io.out("");

  const now = seen.plan.quarter_goal;
  io.out(now === undefined ? c.noGoal : c.goal(oneLine(now)));
  const goal = await io.askOrStop(now === undefined ? c.askGoalNone : c.askGoal);
  if (goal === undefined) return undefined;
  io.out("");
  const priorities = await io.askList(c.askPriorities);
  if (priorities === undefined) return undefined;
  io.out("");
  return {
    ideas,
    goal: typedLine(goal) || now,
    priorities: priorities.map(typedLine).filter((p) => p !== ""),
  };
}

/**
 * The new week's plan. The ideas and priorities get their numbers while the done items are still
 * in the plan, and past the older weeks' (`taken`), so no number is given twice: a card or a run
 * may still name it.
 */
function nextPlan({ plan, taken }: Seen, answers: Answers, to: string): Plan {
  let full = plan;
  for (const idea of answers.ideas) {
    const agent = idea.agent === undefined ? {} : { agent: idea.agent };
    full = addItem(full, { text: itemText(idea), ...agent }, taken);
  }
  for (const text of answers.priorities) full = addItem(full, { text }, taken);
  const next = newWeek(full, new Date(`${to}T00:00:00Z`));
  return answers.goal === undefined ? next : { ...next, quarter_goal: answers.goal };
}

function showWeek(io: Io, plan: Plan): void {
  const c = copy.week;
  io.out(c.week(plan.week_start));
  if (plan.quarter_goal !== undefined) io.out(c.goal(oneLine(plan.quarter_goal)));
  if (plan.items.length === 0) io.out(c.empty);
  for (const item of plan.items) io.out(c.item(item.id, oneLine(item.text)));
  io.out("");
}

/**
 * The step under the folder's lock: plan.md must hold what the founder saw, and each idea he took
 * must still be open as he read it. The week file is written first, then plan.md, then parked.md,
 * so a stop between two of them loses nothing.
 */
const start =
  (root: string, io: Io, seen: Seen, taken: ParkedIdea[], next: Plan) =>
  async (texts: LogTexts): Promise<Work> => {
    const c = copy.week;
    if (texts["plan.md"] !== seen.text) return refused(c.changedMeanwhile);
    const parked = logValue(texts["parked.md"], "parked.md", parseParked, []);
    if (!parked.ok) return withIssues(parked.issues);
    let ideas = parked.value;
    const closed: { before: ParkedIdea; after: ParkedIdea }[] = [];
    for (const before of taken) {
      if (!sameValue(ideas.find((i) => i.id === before.id) ?? null, before)) {
        return refused(c.changedMeanwhile);
      }
      const after: ParkedIdea = { ...before, status: "done" };
      ideas = replaced(ideas, after);
      closed.push({ before, after });
    }
    const problem = await keepProblem(root, seen);
    if (problem !== undefined) return refused(problem);
    const from = seen.plan.week_start;
    const kept = (await keptWeek(root, from, seen.text)) === "absent";
    const to = next.week_start;
    const after = rendered(next, "plan.md", renderPlan, parsePlan);
    return {
      kind: "write",
      ...(kept ? { weekFile: { act: "keep", week: from, text: seen.text } } : {}),
      writes: [
        ["plan.md", after],
        ...(closed.length === 0 ? [] : [["parked.md", ideasText(ideas)] as ["parked.md", string]]),
      ],
      journal: {
        version: 1,
        at: stamp(io),
        changes: [{ kind: "week", from, to, before: seen.text, after, kept, ideas: closed }],
      },
      out: [c.started(to, next.items.length), copy.desk.undoHint],
      syncedHint: c.synced,
    };
  };

type Started = Extract<JournalChange, { kind: "week" }>;

/**
 * `upstairs desk undo` of a new week: the whole step or nothing. plan.md, each idea and the week
 * file the step made must be as it left them, and the week must not be on the Desk.
 */
export async function undoWeek(root: string, change: Started, texts: LogTexts): Promise<Work> {
  const { from, to, before, after } = change;
  const week = (text: string): string | undefined => {
    const plan = parsePlan(text, "upstairs/plan.md");
    return plan.ok ? plan.value.week_start : undefined;
  };
  // The journal's texts go into plan.md whole, so they must be the plans it says they are.
  if (week(before) !== from || week(after) !== to) return refused(copy.desk.nothingToUndo);
  if (await weekReachedDesk(root, to)) return refused(copy.week.onDesk(to));
  if (texts["plan.md"] !== after) return refused(copy.desk.changedSince("upstairs/plan.md"));
  const parked = logValue(texts["parked.md"], "parked.md", parseParked, []);
  if (!parked.ok) return withIssues(parked.issues);
  let ideas = parked.value;
  for (const idea of change.ideas) {
    const now = ideas.find((i) => i.id === idea.after.id);
    if (now === undefined || !sameValue(now, idea.after)) {
      return refused(copy.desk.changedSince(idea.after.id));
    }
    ideas = replaced(ideas, idea.before);
  }
  const path = weekPath(from);
  const kept = change.kept ? await keptWeek(root, from, before) : "absent";
  if (kept !== "absent" && kept !== "same") return refused(copy.desk.changedSince(path));
  return {
    kind: "write",
    // The ideas first: a stop before plan.md leaves an idea parked and planned, never lost.
    writes: [
      ...(change.ideas.length === 0
        ? []
        : [["parked.md", ideasText(ideas)] as ["parked.md", string]]),
      ["plan.md", before],
    ],
    ...(kept === "same" ? { weekFile: { act: "remove", week: from, text: before } } : {}),
    journal: "drop",
    out: [
      copy.week.back(from),
      ...(kept === "same" ? [copy.week.keptGone(path)] : []),
      ...change.ideas.map((i) => copy.desk.parkedAgain(i.after.id)),
    ],
  };
}

function wrongArguments(args: string[], io: Io): number | undefined {
  const [arg] = args;
  if (arg === undefined) return undefined;
  if (args.length === 1 && (arg === "-h" || arg === "--help")) {
    io.out(copy.week.usage);
    return 0;
  }
  io.err(arg.startsWith("-") ? copy.unknownOption(arg) : copy.unexpectedArgument("week new", arg));
  io.err(copy.week.usage);
  return 2;
}

/** `upstairs week new`; the exit code is 0 also when the week is there already, 1 for a no. */
export async function weekNew(args: string[], io: Io): Promise<number> {
  const c = copy.week;
  const wrong = wrongArguments(args, io);
  if (wrong !== undefined) return wrong;
  if (!io.terminal) {
    io.err(c.noTerminal);
    return 1;
  }
  const root = await deskRoot(io);
  if (typeof root === "number") return root;
  const to = newWeekStart(io.now());
  let seen = await startable(root, io, to);
  if (typeof seen === "number") return seen;
  let syncs = await hasDesk(root, io);
  if (syncs) {
    io.out(c.syncing);
    const end = await syncNow(root, io);
    if (end === "failed") return 1;
    syncs = end === "done";
    seen = await startable(root, io, to);
    if (typeof seen === "number") return seen;
  }

  preview(io, seen, to, syncs);
  const answers = await askAll(io, seen);
  if (answers === undefined) {
    io.err(c.stopped);
    return 1;
  }
  const next = nextPlan(seen, answers, to);
  showWeek(io, next);
  if (!isYes((await io.askOrStop(c.ask(to))) ?? "")) {
    io.err(c.stopped);
    return 1;
  }
  // An edit made on the Desk meanwhile comes into plan.md here, and `start` then refuses.
  if (syncs && (await syncNow(root, io)) === "failed") return 1;
  return editLogs(root, io, start(root, io, seen, answers.ideas, next));
}
