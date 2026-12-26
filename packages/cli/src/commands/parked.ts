import {
  addItem,
  isPlanCurrentFor,
  localWeekStart,
  parseParked,
  parsePlan,
  renderParked,
  renderPlan,
  type ParkedIdea,
  type PlanItem,
} from "@upstairs/core";
import { copy } from "../copy.ts";
import {
  deskRoot,
  editLogs,
  logValue,
  readLogOnce,
  refused,
  rendered,
  stamp,
  takenItemIds,
  withIssues,
  type LogTexts,
  type Work,
} from "../folder-write.ts";
import type { Io } from "../io.ts";
import { oneLine } from "../text.ts";

// `npx upstairs parked` (call 363, decision 208): the open ideas of upstairs/parked.md, oldest
// first, and the founder's answer to one, as the Desk's parked review gives it (call 360):
// `keep` leaves it parked, `drop` drops it, `plan` sets it done and adds its text as the next
// item of this week's plan, with the idea's agent. `upstairs desk undo` takes back a drop or a
// plan. The weekly review card on the desk closes with `upstairs desk done` (the open ideas it
// lists count as reviewed) or `upstairs desk drop` (they come back at the next Friday review).

type Sub = "keep" | "drop" | "plan";
type Parsed = { sub: "list" } | { sub: "help" } | { sub: Sub; id: string };

const ID = /^I[1-9][0-9]*$/;
/** A plan item's text holds at most this many characters (code points), as the Desk cuts it. */
export const ITEM_MAX = 10_000;

function usage(io: Io, message: string): number {
  io.err(message);
  io.err(copy.parked.usage);
  return 2;
}

function parseArgs(args: string[], io: Io): Parsed | number {
  const p = copy.parked;
  const [sub, first, extra] = args;
  if (sub === undefined) return { sub: "list" };
  if (sub === "-h" || sub === "--help") return { sub: "help" };
  if (sub !== "keep" && sub !== "drop" && sub !== "plan") {
    return usage(io, sub.startsWith("-") ? copy.unknownOption(sub) : p.unknownSubcommand(sub));
  }
  if (first === undefined || first.startsWith("-")) return usage(io, p.needsId(sub));
  const id = first.toUpperCase();
  if (!ID.test(id)) return usage(io, p.notId(first));
  if (extra !== undefined) {
    return usage(
      io,
      extra.startsWith("-")
        ? copy.unknownOption(extra)
        : copy.unexpectedArgument(`parked ${sub}`, extra),
    );
  }
  return { sub, id };
}

/** Oldest first: the day the idea was parked, then its number. */
export function oldestFirst(a: ParkedIdea, b: ParkedIdea): number {
  if (a.date !== b.date) return a.date < b.date ? -1 : 1;
  return Number(a.id.slice(1)) - Number(b.id.slice(1));
}

/** The ideas of parked.md, or the exit code after the lines that say why they do not read. */
async function readIdeas(root: string, io: Io): Promise<ParkedIdea[] | number> {
  const text = await readLogOnce(root, io, "parked.md");
  if (typeof text === "number") return text;
  const parked = logValue(text, "parked.md", parseParked, []);
  if (parked.ok) return parked.value;
  io.err(copy.desk.issuesRead);
  for (const issue of parked.issues) io.err(copy.issue(issue.path, oneLine(issue.message)));
  return 1;
}

async function list(root: string, io: Io): Promise<number> {
  const p = copy.parked;
  const ideas = await readIdeas(root, io);
  if (typeof ideas === "number") return ideas;
  const open = ideas.filter((i) => i.status === "open").sort(oldestFirst);
  if (open.length === 0) {
    io.out(p.empty);
    return 0;
  }
  for (const idea of open) {
    io.out(p.line(idea.id, idea.date, oneLine(idea.text), oneLine(idea.reason)));
  }
  io.out("");
  io.out(p.howTo);
  return 0;
}

/** The open idea `id`, or why it takes no answer. */
function openIdea(ideas: ParkedIdea[], id: string): ParkedIdea | string {
  const idea = ideas.find((i) => i.id === id);
  if (idea === undefined) return copy.parked.notFound(id);
  if (idea.status !== "open") return copy.parked.closed(id, idea.status);
  return idea;
}

/** `keep` writes nothing: the idea stays open in parked.md. */
async function keep(root: string, io: Io, id: string): Promise<number> {
  const ideas = await readIdeas(root, io);
  if (typeof ideas === "number") return ideas;
  const idea = openIdea(ideas, id);
  if (typeof idea === "string") {
    io.err(idea);
    return 1;
  }
  io.out(copy.parked.kept(id));
  return 0;
}

export const ideasText = (ideas: ParkedIdea[]): string =>
  rendered(ideas, "parked.md", renderParked, parseParked);

/** The ideas with `idea` in the place of the idea with its id. */
export function replaced(ideas: ParkedIdea[], idea: ParkedIdea): ParkedIdea[] {
  return ideas.map((i) => (i.id === idea.id ? idea : i));
}

/** The open idea under the lock, or the refusal. */
function found(texts: LogTexts, id: string): { ideas: ParkedIdea[]; idea: ParkedIdea } | Work {
  const parked = logValue(texts["parked.md"], "parked.md", parseParked, []);
  if (!parked.ok) return withIssues(parked.issues);
  const idea = openIdea(parked.value, id);
  if (typeof idea === "string") return refused(idea);
  return { ideas: parked.value, idea };
}

const drop =
  (id: string, io: Io) =>
  (texts: LogTexts): Work => {
    const open = found(texts, id);
    if (!("idea" in open)) return open;
    const before = open.idea;
    const after: ParkedIdea = { ...before, status: "dropped" };
    return {
      kind: "write",
      writes: [["parked.md", ideasText(replaced(open.ideas, after))]],
      journal: { version: 1, at: stamp(io), changes: [{ kind: "idea", before, after }] },
      out: [copy.parked.dropped(id), copy.desk.undoHint],
    };
  };

/**
 * The plan item's text, as the Desk's `review_parked_idea` makes it: the idea's text on one
 * line, trimmed and cut to ITEM_MAX characters, or its reason when the text is empty.
 */
export function itemText(idea: ParkedIdea): string {
  const text = Array.from(idea.text.replace(/\s+/g, " ").trim()).slice(0, ITEM_MAX).join("");
  return text === "" ? idea.reason : text;
}

/**
 * `plan` adds the idea to this week's plan as its next item, with the idea's agent, and sets
 * the idea done. plan.md must be this week's or a later week's, as on the Desk; an older plan
 * is refused. The plan item is written first, so the idea never closes without it.
 */
const plan =
  (root: string, id: string, io: Io) =>
  async (texts: LogTexts): Promise<Work> => {
    const p = copy.parked;
    const open = found(texts, id);
    if (!("idea" in open)) return open;
    const planText = texts["plan.md"];
    if (planText === undefined) return refused(p.noPlan(id));
    const current = parsePlan(planText, "upstairs/plan.md");
    if (!current.ok) return withIssues(current.issues);
    if (!isPlanCurrentFor(current.value, localWeekStart(io.now()))) {
      return refused(p.oldWeek(current.value.week_start, id));
    }
    const before = open.idea;
    const next = addItem(
      current.value,
      {
        text: itemText(before),
        ...(before.agent === undefined ? {} : { agent: before.agent }),
      },
      await takenItemIds(root, texts["desk.md"]),
    );
    const added: PlanItem | undefined = next.items.at(-1);
    if (added === undefined) throw new Error("addItem added nothing");
    const after: ParkedIdea = { ...before, status: "done" };
    return {
      kind: "write",
      writes: [
        ["plan.md", rendered(next, "plan.md", renderPlan, parsePlan)],
        ["parked.md", ideasText(replaced(open.ideas, after))],
      ],
      journal: {
        version: 1,
        at: stamp(io),
        changes: [
          { kind: "plan_item", week_start: next.week_start, added },
          { kind: "idea", before, after },
        ],
      },
      out: [p.planned(id, added.id), copy.desk.undoHint],
    };
  };

/**
 * `upstairs parked`: lists the open ideas (the default), or answers one with `keep <id>`,
 * `drop <id>` or `plan <id>`. A drop and a plan take the folder's lock and sync after when this
 * device is signed in; a keep writes nothing.
 */
export async function parked(args: string[], io: Io): Promise<number> {
  const parsed = parseArgs(args, io);
  if (typeof parsed === "number") return parsed;
  if (parsed.sub === "help") {
    io.out(copy.parked.usage);
    return 0;
  }
  const root = await deskRoot(io);
  if (typeof root === "number") return root;
  switch (parsed.sub) {
    case "list":
      return list(root, io);
    case "keep":
      return keep(root, io, parsed.id);
    case "drop":
      return editLogs(root, io, drop(parsed.id, io));
    case "plan":
      return editLogs(root, io, plan(root, parsed.id, io));
  }
}
