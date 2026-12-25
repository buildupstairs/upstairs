import {
  loadFolder,
  parsePlan,
  renderPlan,
  reportsOf,
  sameValue,
  type Plan,
  type PlanItem,
  type Run,
} from "@upstairs/core";
import { saysYes } from "../ask.ts";
import { copy } from "../copy.ts";
import {
  deskRoot,
  editLogs,
  printIssues,
  readLogOnce,
  refused,
  rendered,
  stamp,
  withIssues,
  type LogTexts,
  type Work,
} from "../folder-write.ts";
import type { Io } from "../io.ts";
import { oneLine } from "../text.ts";

// `npx upstairs done P1` (row 7, decision 795): the founder's own yes to a finished item of the
// plan, in the terminal. It marks the item in plan.md, as he can by hand, and the change syncs
// like any other of his. A tool only reports a finished item, with log_run; the rules in
// AGENTS.md tell it never to run this, and without a terminal on stdin the command refuses, as
// `upstairs decide` does. Before it marks anything it shows the item and what the tools reported,
// and asks: the number in a tool's message can be another item's by now.

const ITEM_ID = /^[Pp][1-9][0-9]{0,9}$/;

/** The plan and its open item `id`, or why there is nothing to mark. */
function openItem(text: string | undefined, id: string): { plan: Plan; item: PlanItem } | Work {
  if (text === undefined) return refused(copy.done.noPlan);
  const plan = parsePlan(text, "upstairs/plan.md");
  if (!plan.ok) return withIssues(plan.issues);
  const item = plan.value.items.find((i) => i.id === id);
  if (item === undefined) return refused(copy.done.notFound(id));
  if (item.done) return refused(copy.done.already(id));
  return { plan: plan.value, item };
}

/** The most characters of one run's text the question shows. */
const REPORT_CHARS = 1000;

/** What a run says of its work, without the headings Upstairs writes, each line safe to print. */
function reportLines(run: Run): string[] {
  const head = copy.done.reportedBy(run.id, oneLine(run.source), run.date, oneLine(run.task));
  const said = run.text.replace(/^### Finishes: .*$/gm, "").trim();
  if (said === "") return [head];
  const chars = Array.from(said);
  const shown = chars.slice(0, REPORT_CHARS).join("").trimEnd();
  return [
    head,
    ...shown.split("\n").map((l) => (oneLine(l) === "" ? "" : `  ${oneLine(l)}`)),
    ...(chars.length > REPORT_CHARS ? [copy.done.more] : []),
  ];
}

const mark =
  (id: string, seen: PlanItem, io: Io) =>
  (texts: LogTexts): Work => {
    const found = openItem(texts["plan.md"], id);
    if (!("item" in found)) return found;
    const { plan, item: before } = found;
    if (!sameValue(before, seen)) return refused(copy.decide.changedMeanwhile(id));
    const after: PlanItem = { ...before, done: true };
    const next = {
      ...plan,
      items: plan.items.map((item) => (item === before ? after : item)),
    };
    return {
      kind: "write",
      writes: [["plan.md", rendered(next, "plan.md", renderPlan, parsePlan)]],
      journal: {
        version: 1,
        at: stamp(io),
        changes: [{ kind: "item_done", week_start: next.week_start, before, after }],
      },
      out: [copy.done.marked(id), copy.desk.undoHint],
    };
  };

export async function done(args: string[], io: Io): Promise<number> {
  const [id, ...rest] = args;
  if (rest.length === 0 && (id === "--help" || id === "-h")) {
    io.out(copy.done.usage);
    return 0;
  }
  if (id === undefined || rest.length > 0 || !ITEM_ID.test(id)) {
    io.err(copy.done.usage);
    return 2;
  }
  if (!io.terminal) {
    io.err(copy.done.noTerminal);
    return 1;
  }
  const root = await deskRoot(io);
  if (typeof root === "number") return root;
  const wanted = id.toUpperCase();
  const text = await readLogOnce(root, io, "plan.md");
  if (typeof text === "number") return text;
  const found = openItem(text, wanted);
  if (!("item" in found)) {
    if (found.kind === "issues") printIssues(io, found.issues);
    if (found.kind === "refused") for (const line of found.lines) io.err(line);
    return 1;
  }
  const { item } = found;
  io.out(copy.done.item(wanted, oneLine(item.text)));
  const reports = reportsOf(item, (await loadFolder(root)).folder.runs ?? []);
  if (reports.length === 0) io.out(copy.done.notReported);
  for (const run of reports) for (const line of reportLines(run)) io.out(line);
  if (!(await saysYes(io, copy.done.ask(wanted)))) {
    io.err(copy.done.staysOpen(wanted));
    return 1;
  }
  return editLogs(root, io, mark(wanted, item, io));
}
