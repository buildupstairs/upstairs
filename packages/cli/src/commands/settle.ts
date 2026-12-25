import {
  appendDecision,
  decisionStatus,
  isOldReport,
  parseDecisions,
  renderDecisions,
  sameDecision,
  sameValue,
  type Decision,
  type SettleAction,
} from "@upstairs/core";
import { saysYes } from "../ask.ts";
import { copy } from "../copy.ts";
import { readCredentials, serverOrigin, signIns } from "../credentials.ts";
import {
  dropJournal,
  editLogs,
  logValue,
  printIssues,
  reachedDesk,
  readLogOnce,
  refused,
  rendered,
  stamp,
  today,
  withIssues,
  type JournalChange,
  type LogTexts,
  type Work,
} from "../folder-write.ts";
import type { Io } from "../io.ts";
import { credentialsLine } from "../sync/after-write.ts";
import { folderOwner } from "../sync/bound.ts";
import { ownDesk } from "../sync/own-desk.ts";
import { oneLine } from "../text.ts";

// `npx upstairs decide D4 --confirm` and `--discard` (row 6, decisions 791, 793 and 795): the
// founder's yes or no to a decision a tool reported. A folder that has synced has a Desk, so the
// answer goes through it (POST /api/sync/settle): one record, one undo, no double yes. It syncs
// first, follows the decision by its content and writes no file itself; the sync after it brings
// the files in step. A folder that never synced has no Desk, so the command writes decisions.md.
// `npx upstairs desk undo` takes either back.
//
// A number is only a number: a sync can have given it to another tool's decision since a tool
// named it. So both ways show the whole text, who reported it and when, and ask before anything
// is sent or written. They ask outside the folder's lock and settle only what was shown.

type Change<K extends JournalChange["kind"]> = Extract<JournalChange, { kind: K }>;

const decisionsText = (log: Decision[]): string =>
  rendered(log, "decisions.md", renderDecisions, parseDecisions);
const readLog = (texts: LogTexts) =>
  logValue(texts["decisions.md"], "decisions.md", parseDecisions, []);
const waits = (decision: Decision): boolean => decisionStatus(decision) === "reported";

/** Why `id` cannot be settled when it is not there: a yes may have given it a new number. */
function absent(log: Decision[], id: string, otherwise: string): string {
  const yes = log.findLast((d) => d.source === `upstairs desk ${id}`);
  return yes === undefined ? otherwise : copy.decide.confirmedAlready(id, yes.id);
}

/** The reported decision `id`, or the line that says why there is nothing to settle. */
function reported(log: Decision[], id: string): Decision | string {
  const decision = log.find((d) => d.id === id);
  if (decision === undefined) return absent(log, id, copy.decide.notFound(id));
  return waits(decision) ? decision : copy.decide.confirmedAlready(id);
}

/** Prints the whole decision, who reported it and when. */
function show(io: Io, { id, source, date, text }: Decision): void {
  io.out(copy.decide.reportedBy(id, oneLine(source), date));
  for (const line of text.split("\n").map(oneLine)) io.out(line === "" ? "" : `  ${line}`);
}

/** Shows the decision and asks for the founder's yes; a no says that it still waits. */
async function agreed(io: Io, decision: Decision, action: SettleAction): Promise<boolean> {
  const d = copy.decide;
  show(io, decision);
  const question = action === "confirm" ? d.askConfirm(decision.id) : d.askDiscard(decision.id);
  if (await saysYes(io, question)) return true;
  io.err(d.stillWaits(decision.id));
  return false;
}

/** The log as it stands, or the exit code after the lines for a file that does not read. */
async function readDecisions(root: string, io: Io): Promise<Decision[] | number> {
  const text = await readLogOnce(root, io, "decisions.md");
  if (typeof text === "number") return text;
  const log = logValue(text, "decisions.md", parseDecisions, []);
  if (log.ok) return log.value;
  printIssues(io, log.issues);
  return 1;
}

/** Prints why nothing changed; the exit code. */
function say(io: Io, ...lines: string[]): number {
  for (const line of lines) io.err(line);
  return 1;
}

/** The line that says what became of `id`, whose decision is `now` after it. */
function settledLine(id: string, action: SettleAction, now: string | undefined): string {
  if (action === "discard") return copy.decide.discarded(id);
  return now === undefined || now === id
    ? copy.decide.confirmed(id)
    : copy.decide.confirmedAs(id, now);
}

/**
 * The answer in the files of a folder that never synced: an old report is confirmed where it
 * stands, so it never beats a choice made since; a later one becomes a new entry at the end, the
 * newest, and the old one goes; a discarded one goes.
 */
const inFiles =
  (seen: Decision, action: SettleAction, io: Io) =>
  (texts: LogTexts): Work => {
    const { id } = seen;
    const log = readLog(texts);
    if (!log.ok) return withIssues(log.issues);
    const before = reported(log.value, id);
    if (typeof before === "string") return refused(before);
    if (!sameValue(before, seen)) return refused(copy.decide.changedMeanwhile(id));
    const at = log.value.indexOf(before);
    let next = log.value.filter((d) => d !== before);
    let after: Decision | undefined;
    if (action === "confirm" && isOldReport(before)) {
      after = { ...before, confirmed: "founder" };
      next = log.value.with(at, after);
    } else if (action === "confirm") {
      // Numbered on the whole log, so the new entry never takes the old one's number.
      const appended = appendDecision(log.value, {
        date: today(io),
        origin: "founder",
        source: `upstairs desk ${id}`,
        text: before.text,
      });
      if (!appended.ok) return withIssues(appended.issues);
      after = appended.value.at(-1);
      if (after === undefined) throw new Error("appendDecision added nothing");
      next = [...next, after];
    }
    return {
      kind: "write",
      writes: [["decisions.md", decisionsText(next)]],
      journal: {
        version: 1,
        at: stamp(io),
        changes: [{ kind: "settled", at, before, ...(after === undefined ? {} : { after }) }],
      },
      out: [settledLine(id, action, after?.id), copy.desk.undoHint],
    };
  };

/** The log after the undo of an answer in the files, or the refusal. */
export async function unsettled(
  root: string,
  log: Decision[],
  change: Change<"settled">,
): Promise<Decision[] | Work> {
  const { at, before, after } = change;
  if (after !== undefined) {
    const now = log.find((d) => d.id === after.id);
    if (now === undefined || !sameValue(now, after)) {
      return refused(copy.desk.changedSince(after.id));
    }
    if (await reachedDesk(root, after.id)) return refused(copy.desk.onDesk(after.id));
  }
  const rest = log.filter((d) => d.id !== after?.id);
  // Its number went to another decision since: putting it back would make two of one number.
  if (rest.some((d) => d.id === before.id)) return refused(copy.desk.changedSince(before.id));
  return rest.toSpliced(at, 0, before);
}

type Refused = { kind: "offline" | "bad_answer" | "status" | "refused"; error?: string };

/** The refusals that name this device or its account, in sync's own words. */
function deviceLine(reply: Refused, host: string): string | undefined {
  switch (reply.error) {
    case "unauthorized":
      return copy.sync.unauthorized(host);
    case "not_open":
      return copy.sync.notOpen;
    case "too_many":
      return copy.sync.tooMany;
    default:
      return undefined;
  }
}

/** What the Desk's refusal of an answer says, line by line. */
function refusal(reply: Refused, id: string, host: string): string[] {
  const d = copy.decide;
  // The Desk may have it: the answer can be lost after it was taken.
  if (reply.kind === "offline") return [d.noAnswer(id, host)];
  const device = deviceLine(reply, host);
  if (device !== undefined) return [device, d.stillWaits(id)];
  switch (reply.error) {
    // Settled between the sync and this request.
    case "decision_not_found":
    case "not_reported":
      return [d.gone(id)];
    case "decision_changed":
      return [d.changed(id)];
    default:
      return [d.failed(id, host)];
  }
}

/**
 * The answer through the Desk. The number is the Desk's only after a sync, so a decision the
 * sync renumbered is named with its new number and nothing changes. The request runs under the
 * folder's lock, as the undo of a choice does, and carries the text the founder read and agreed to.
 */
async function throughDesk(
  root: string,
  io: Io,
  id: string,
  action: SettleAction,
): Promise<number> {
  const d = copy.decide;
  const log = await readDecisions(root, io);
  if (typeof log === "number") return log;
  const wanted = reported(log, id);
  if (typeof wanted === "string") return say(io, wanted);
  const own = await ownDesk(root, io);
  if (own.kind === "refused") return say(io, own.line, d.stillWaits(id));
  // Loaded only now: the engine reaches the network and core's MCP module.
  const { syncFiles } = await import("../sync/mcp-sync.ts");
  if (!(await syncFiles(root, io, (reason) => reason))) return say(io, d.stillWaits(id));
  const synced = await readDecisions(root, io);
  if (typeof synced === "number") return synced;
  // By content: the number may be another decision's now.
  const same = synced.filter((e) => sameDecision(e, wanted));
  const now = same.find((e) => e.id === id) ?? same[0];
  if (now === undefined) return say(io, absent(synced, id, d.gone(id)));
  if (now.id !== id) {
    show(io, now);
    return say(io, d.renumbered(id, now.id, `--${action}`));
  }
  if (!waits(now)) return say(io, d.confirmedAlready(id));
  if (!(await agreed(io, now, action))) return 1;
  const { settleDecision } = await import("../sync/client.ts");

  return editLogs(root, io, async (texts): Promise<Work> => {
    const latest = readLog(texts);
    if (!latest.ok) return withIssues(latest.issues);
    if (!latest.value.some((e) => sameValue(e, now))) return refused(d.changedMeanwhile(id));
    const reply = await settleDecision(io, own.origin, own.token, {
      op: action,
      decision: Number(id.slice(1)),
      text: now.text,
    });
    if (!reply.ok) return refused(...refusal(reply, id, own.host));
    const { event, decision } = reply.data;
    return {
      kind: "write",
      writes: [],
      journal: {
        version: 1,
        at: stamp(io),
        changes: [{ kind: "settled_desk", event, decision: now }],
      },
      out: [
        settledLine(id, action, decision === undefined ? undefined : `D${decision}`),
        copy.desk.undoHint,
      ],
      syncedHint: d.undoInTime,
      syncFailed: d.syncFailed,
    };
  });
}

/** The answer in a folder without a Desk. */
async function withoutDesk(
  root: string,
  io: Io,
  id: string,
  action: SettleAction,
): Promise<number> {
  const d = copy.decide;
  const log = await readDecisions(root, io);
  if (typeof log === "number") return log;
  const wanted = reported(log, id);
  if (typeof wanted === "string") return say(io, wanted);
  // A fresh clone of a folder another computer syncs looks the same. An answer written here
  // would come undone at its first sync, so a device that can sync does that first.
  const origin = serverOrigin(io.env);
  const read = await readCredentials(io.env);
  if (!read.ok) return say(io, credentialsLine(read), d.stillWaits(id));
  if (origin !== undefined && signIns(read, origin).length > 0) {
    return say(io, d.syncFirst, d.stillWaits(id));
  }
  if (!(await agreed(io, wanted, action))) return 1;
  return editLogs(root, io, inFiles(wanted, action, io));
}

/** `upstairs decide <id> --confirm | --discard`, in a project `decide` has found. */
export async function settle(
  root: string,
  io: Io,
  id: string,
  action: SettleAction,
): Promise<number> {
  // A sync's state that names no company is still a Desk's folder: ownDesk refuses it.
  return (await folderOwner(root)).kind === "none"
    ? withoutDesk(root, io, id, action)
    : throughDesk(root, io, id, action);
}

/** What the undo of an answer on the Desk leaves to finish outside the folder's lock. */
export type SettledUndo = { took?: string; unsure?: Decision };

/** The undo of an answer the Desk took. Only a 200 changes anything, the journal included. */
export async function undoOnTheDesk(
  root: string,
  io: Io,
  change: Change<"settled_desk">,
  end: SettledUndo,
): Promise<Work> {
  const own = await ownDesk(root, io);
  if (own.kind === "refused") return refused(own.line);
  const { settleDecision } = await import("../sync/client.ts");
  const reply = await settleDecision(io, own.origin, own.token, {
    op: "undo",
    event: change.event,
  });
  if (!reply.ok) {
    if (reply.kind === "refused" && reply.error === "not_undoable") {
      // The Desk also says this to a retry whose first answer was lost: one sync decides.
      end.unsure = change.decision;
      return refused();
    }
    if (reply.kind === "refused" && reply.error === "undo_expired") {
      return refused(copy.decide.undoTooLate(change.decision.id));
    }
    if (reply.kind === "refused" && reply.error === "event_not_found") {
      return refused(copy.decide.noAnswerThere(change.decision.id));
    }
    return refused(deviceLine(reply, own.host) ?? copy.desk.undoFailed(own.host));
  }
  const { decision } = reply.data;
  end.took = decision === undefined ? change.decision.id : `D${decision}`;
  return {
    kind: "write",
    writes: [],
    journal: "drop",
    out: [],
    syncFailed: copy.sync.afterUndoFailed,
  };
}

/** After an undo the Desk called not undoable: one sync, and the decision waits again or not. */
export async function settleUnsureUndo(root: string, io: Io, answered: Decision): Promise<number> {
  const { syncFiles } = await import("../sync/mcp-sync.ts");
  if (await syncFiles(root, io, copy.sync.afterUndoFailed)) {
    const text = await readLogOnce(root, io, "decisions.md");
    if (typeof text === "number") return text;
    const log = logValue(text, "decisions.md", parseDecisions, []);
    const back = log.ok ? log.value.find((d) => sameDecision(d, answered) && waits(d)) : undefined;
    if (back !== undefined) {
      await dropJournal(root);
      io.out(copy.decide.waitsAgain(back.id));
      return 0;
    }
  }
  io.err(copy.decide.stands(answered.id));
  return 1;
}
