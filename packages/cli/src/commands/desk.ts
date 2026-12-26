import {
  answered,
  appendDecision,
  cardOptions,
  parseDecisions,
  parseDesk,
  parseParked,
  parsePlan,
  renderDecisions,
  renderDesk,
  renderParked,
  renderPlan,
  sameValue,
  type DeskCard,
  type Decision,
  type ParkedIdea,
} from "@upstairs/core";
import { copy } from "../copy.ts";
import { readCredentials, serverOrigin, signIns, type Credential } from "../credentials.ts";
import {
  deskRoot,
  dropJournal,
  editLogs,
  logValue,
  reachedDesk,
  readJournal,
  readLogOnce,
  refused,
  rendered,
  stamp,
  today,
  withIssues,
  type LogName,
  type JournalChange,
  type LogTexts,
  type Work,
} from "../folder-write.ts";
import type { Io } from "../io.ts";
import { syncAfterWrite } from "../sync/after-write.ts";
import { folderOwner, ownSignIn } from "../sync/bound.ts";
import { oneLine } from "../text.ts";
import { settleUnsureUndo, undoOnTheDesk, unsettled, type SettledUndo } from "./settle.ts";
import { undoWeek } from "./week-new.ts";

// `npx upstairs desk` (call 363, decision 208): the open cards of upstairs/desk.md, newest
// first; `done` and `drop` close one, `choose` closes a decision card with the founder's choice
// as a founder decision, as the Desk records it (call 236), and `undo` takes back the last change
// of `upstairs desk`, `parked`, `decide`, `done` or `week new`. A decision card never closes as done: only a choice
// records its decision (principle 4), and `drop` closes it without one, as the Desk's Reject.

/** The reasons of decision 29 as the command line takes them. */
const REASONS = ["not-needed", "wrong-approach", "already-done", "other"] as const;
type Reason = (typeof REASONS)[number];

type Parsed =
  | { sub: "list" }
  | { sub: "help" }
  | { sub: "done"; code: string }
  | { sub: "drop"; code: string; reason: Reason | undefined }
  | { sub: "choose"; code: string; option: number }
  | { sub: "undo" };

const CODE = /^[PGRC][0-9]{2,}$/;

function usage(io: Io, message: string): number {
  io.err(message);
  io.err(copy.desk.usage);
  return 2;
}

function isReason(value: string): value is Reason {
  return (REASONS as readonly string[]).includes(value);
}

/** Reads the arguments; prints a usage error and returns its exit code when they are wrong. */
function parseArgs(args: string[], io: Io): Parsed | number {
  const d = copy.desk;
  const [sub, ...rest] = args;
  if (sub === undefined) return { sub: "list" };
  if (sub === "-h" || sub === "--help") return { sub: "help" };
  /** A usage error for the argument at `at` and after, when there is one. */
  const extra = (at: number): number | undefined => {
    const arg = rest[at];
    if (arg === undefined) return undefined;
    return usage(
      io,
      arg.startsWith("-") ? copy.unknownOption(arg) : copy.unexpectedArgument(`desk ${sub}`, arg),
    );
  };
  if (sub === "undo") return extra(0) ?? { sub };
  if (sub !== "done" && sub !== "drop" && sub !== "choose") {
    return usage(io, sub.startsWith("-") ? copy.unknownOption(sub) : d.unknownSubcommand(sub));
  }
  const [first] = rest;
  if (first === undefined || first.startsWith("-")) return usage(io, d.needsCode(sub));
  const code = first.toUpperCase();
  if (!CODE.test(code)) return usage(io, d.notCode(first));
  if (sub === "done") return extra(1) ?? { sub, code };
  if (sub === "choose") {
    const option = rest[1];
    if (option === undefined) return usage(io, d.needsOption(code));
    if (!/^[1-9][0-9]?$/.test(option)) return usage(io, d.notOption(option));
    return extra(2) ?? { sub, code, option: Number(option) };
  }
  let reason: Reason | undefined;
  for (let at = 1; at < rest.length; at += 2) {
    if (rest[at] !== "--reason") return extra(at) ?? 2;
    const value = rest[at + 1];
    if (value === undefined || value.startsWith("-")) return usage(io, d.needsReason);
    if (!isReason(value)) return usage(io, d.unknownReason(value));
    if (reason !== undefined) return usage(io, d.oneReason);
    reason = value;
  }
  return { sub, code, reason };
}

const deskText = (cards: DeskCard[]): string => rendered(cards, "desk.md", renderDesk, parseDesk);

/** The desk with `card` in the place of the card with its code. */
function replaced(cards: DeskCard[], card: DeskCard): DeskCard[] {
  return cards.map((c) => (c.code === card.code ? card : c));
}

/** The open card `code` on the desk, or the refusal that says why it cannot change. */
function openCard(texts: LogTexts, code: string): { cards: DeskCard[]; card: DeskCard } | Work {
  const desk = logValue(texts["desk.md"], "desk.md", parseDesk, []);
  if (!desk.ok) return withIssues(desk.issues);
  const card = desk.value.find((c) => c.code === code);
  if (card === undefined) return refused(copy.desk.notFound(code));
  if (card.status !== "open") return refused(copy.desk.closed(code, card.status));
  return { cards: desk.value, card };
}

/** Newest first: the later date, then the order of desk.md, which puts a new card first. */
function newestFirst(cards: DeskCard[]): DeskCard[] {
  return cards
    .map((card, i) => ({ card, i }))
    .sort((a, b) => (a.card.date === b.card.date ? a.i - b.i : a.card.date < b.card.date ? 1 : -1))
    .map(({ card }) => card);
}

async function list(root: string, io: Io): Promise<number> {
  const d = copy.desk;
  const text = await readLogOnce(root, io, "desk.md");
  if (typeof text === "number") return text;
  const desk = logValue(text, "desk.md", parseDesk, []);
  if (!desk.ok) {
    io.err(d.issuesRead);
    for (const issue of desk.issues) io.err(copy.issue(issue.path, oneLine(issue.message)));
    return 1;
  }
  const open = newestFirst(desk.value.filter((c) => c.status === "open"));
  if (open.length === 0) {
    io.out(d.empty);
    return 0;
  }
  for (const card of open) {
    io.out(d.line(card.code, d.kinds[card.kind], oneLine(card.title), oneLine(card.source)));
    for (const option of cardOptions(card) ?? []) io.out(d.option(option.n, oneLine(option.line)));
  }
  io.out("");
  io.out(d.howTo);
  return 0;
}

/** `done` closes an open card that is not a decision. */
const done =
  (code: string, io: Io) =>
  (texts: LogTexts): Work => {
    const found = openCard(texts, code);
    if (!("card" in found)) return found;
    const before = found.card;
    if (before.kind === "decision") return refused(copy.desk.needsChoose(code));
    const after: DeskCard = { ...before, status: "done" };
    return {
      kind: "write",
      writes: [["desk.md", deskText(replaced(found.cards, after))]],
      journal: { version: 1, at: stamp(io), changes: [{ kind: "card", before, after }] },
      out: [copy.desk.done(code), copy.desk.undoHint],
    };
  };

/**
 * `drop` dismisses an open card of any kind, a decision too, which records no decision, as the
 * Desk's Reject (call 236). desk.md has no place for the reason of decision 29, which the Desk
 * keeps in the card's event; the line names it.
 */
const drop =
  (code: string, reason: Reason | undefined, io: Io) =>
  (texts: LogTexts): Work => {
    const found = openCard(texts, code);
    if (!("card" in found)) return found;
    const before = found.card;
    const after: DeskCard = { ...before, status: "dismissed" };
    return {
      kind: "write",
      writes: [["desk.md", deskText(replaced(found.cards, after))]],
      journal: { version: 1, at: stamp(io), changes: [{ kind: "card", before, after }] },
      out: [
        reason === undefined ? copy.desk.dropped(code) : copy.desk.droppedFor(code, reason),
        copy.desk.undoHint,
      ],
    };
  };

/**
 * `choose` closes an open decision card with one of the options its text lists (call 237): the
 * option's line becomes a founder decision with source `upstairs desk <code>`, dated today, and
 * the card is done, as the Desk's `decided` (call 236). The decision is written first, so the
 * card never closes without it.
 */
const choose =
  (code: string, option: number, io: Io) =>
  (texts: LogTexts): Work => {
    const d = copy.desk;
    const found = openCard(texts, code);
    if (!("card" in found)) return found;
    const before = found.card;
    if (before.kind !== "decision") return refused(d.notDecision(code));
    const options = cardOptions(before);
    if (options === null) return refused(d.noOptions(code));
    const chosen = options.find((o) => o.n === option);
    if (chosen === undefined) return refused(d.noOption(code, option, options.length));
    const log = logValue(texts["decisions.md"], "decisions.md", parseDecisions, []);
    if (!log.ok) return withIssues(log.issues);
    const appended = appendDecision(log.value, {
      date: today(io),
      origin: "founder",
      source: `upstairs desk ${code}`,
      text: chosen.line,
    });
    if (!appended.ok) return withIssues(appended.issues);
    const added = appended.value.at(-1);
    if (added === undefined) throw new Error("appendDecision added nothing");
    const after: DeskCard = { ...before, status: "done" };
    return {
      kind: "write",
      writes: [
        ["decisions.md", rendered(appended.value, "decisions.md", renderDecisions, parseDecisions)],
        ["desk.md", deskText(replaced(found.cards, after))],
      ],
      journal: {
        version: 1,
        at: stamp(io),
        changes: [
          { kind: "decision", added },
          { kind: "card", before, after },
        ],
      },
      out: [
        d.chose(added.id, answered(oneLine(before.title), oneLine(chosen.line))),
        d.done(code),
        d.undoHint,
      ],
      // The sync right after sends the choice to the Desk, where undo takes it back for 10 minutes.
      syncedHint: d.choseSynced(added.id),
    };
  };

/**
 * Every decision in decisions.md that says what the journal's choice wrote (origin, source, date
 * and text), by content and not by id: a sync renumbers a decision the Desk already used a
 * number for (ruling R14).
 */
function contentMatches(log: Decision[], added: Decision): Decision[] {
  return log.filter(
    (d) =>
      d.origin === added.origin &&
      d.source === added.source &&
      d.date === added.date &&
      d.text === added.text,
  );
}

/**
 * The one decision `contentMatches` finds, or undefined for none or twins. `last` also requires
 * it to be the last entry, which the local undo needs because it pops it; the undo on the Desk
 * does not, since a later decision from the web or from MCP may follow.
 */
function chosenNow(log: Decision[], added: Decision, last: boolean): Decision | undefined {
  const same = contentMatches(log, added);
  const only = same.length === 1 ? same[0] : undefined;
  return only !== undefined && (!last || only === log.at(-1)) ? only : undefined;
}

/** A journal older than this is past the Desk's own 10 minutes. */
const UNDO_WINDOW_MS = 10 * 60 * 1000;

/** What a refused request of the undo says, in one line. */
function undoRefusal(
  reply: { kind: "offline" | "bad_answer" | "status" | "refused"; error?: string },
  id: string,
  code: string,
  host: string,
): string {
  const d = copy.desk;
  if (reply.kind === "offline") return copy.sync.offline(host);
  if (reply.kind !== "refused") return d.undoFailed(host);
  switch (reply.error) {
    case "not_latest":
      return d.changedOnDesk(code);
    // The card is not on the Desk with this choice, or the 10 minutes ended.
    case "not_undoable":
    case "card_not_found":
    case "undo_expired":
      return d.onDesk(id);
    case "unauthorized":
      return copy.sync.unauthorized(host);
    case "not_open":
      return copy.sync.notOpen;
    case "too_many":
      return copy.sync.tooMany;
    default:
      return d.undoFailed(host);
  }
}

/**
 * The undo of a choice that reached the Desk (decision 430), for a signed-in device inside the
 * 10 minutes: the Desk takes the choice back, and the next sync brings its files in step, so
 * nothing is written here. `undefined` leaves the case to the local undo (no choice, not on the
 * Desk yet, or signed out). The files must still be as the choice left them. Any answer but 200
 * changes nothing, the journal included.
 */
async function undoOnDesk(
  root: string,
  io: Io,
  changes: JournalChange[],
  at: string,
  now: { cards: DeskCard[]; log: Decision[] },
): Promise<
  | { kind: "refused"; work: Work }
  | { kind: "unsure"; id: string; code: string; added: Decision }
  | { kind: "took"; decision: number; code: string }
  | undefined
> {
  const choice = changes.find((c) => c.kind === "decision");
  const card = changes.find((c) => c.kind === "card");
  if (choice?.kind !== "decision" || card?.kind !== "card") return undefined;
  // By content: the id may have changed since the choice (a sync renumbered it), and later
  // decisions may follow. None or twins are left to the local undo, which refuses them.
  const current = chosenNow(now.log, choice.added, false);
  if (current === undefined) return undefined;
  const id = current.id;
  if (!(await reachedDesk(root, id))) return undefined;
  const origin = serverOrigin(io.env);
  if (origin === undefined) return undefined;
  let list: Credential[];
  try {
    const read = await readCredentials(io.env);
    list = read.ok ? signIns(read, origin) : [];
  } catch {
    return undefined;
  }
  if (list.length === 0) return undefined;
  // The same code can be another company's card: only the folder's own Desk takes it back.
  const owner = await folderOwner(root);
  const credential = ownSignIn(owner, list);
  if (credential === undefined) {
    const line =
      owner.kind === "company" ? copy.sync.otherCompany(undefined) : copy.sync.ownerUnknown;
    return { kind: "refused", work: refused(line) };
  }

  const code = card.after.code;
  const currentCard = now.cards.find((c) => c.code === code);
  if (currentCard === undefined || !sameValue(currentCard, card.after)) {
    return { kind: "refused", work: refused(copy.desk.changedSince(code)) };
  }
  const age = io.now().getTime() - Date.parse(at);
  if (!(age < UNDO_WINDOW_MS)) {
    return { kind: "refused", work: refused(copy.desk.onDesk(id)) };
  }
  const host = new URL(origin).host;
  // Loaded only now, as the sync after a write loads its engine: a signed-out command makes no
  // network call and never loads the client.
  const { undoChoice } = await import("../sync/client.ts");
  const reply = await undoChoice(io, origin, credential.token, code);
  // The Desk may have taken it back while the answer was lost: the caller syncs and looks.
  if (!reply.ok && reply.kind === "refused" && reply.error === "not_undoable") {
    return { kind: "unsure", id, code, added: choice.added };
  }
  if (!reply.ok) {
    return {
      kind: "refused",
      work: refused(undoRefusal(reply, id, code, host)),
    };
  }
  return { kind: "took", decision: reply.data, code };
}

/** What an undo of a choice on the Desk left for desk() to finish, outside the folder's lock. */
type Took = {
  decision?: number;
  code?: string;
  unsure?: { id: string; code: string; added: Decision };
  /** The undo of an answer to a reported decision (settle.ts). */
  settled: SettledUndo;
};

/**
 * `undo` takes back the journal's change, once: each record it touched must still be as the
 * change left it, or nothing is taken back. A choice's decision must still be the last of
 * decisions.md and not on the Desk yet (`reachedDesk`). A card or an idea goes back first, then
 * a decision or a plan item leaves, so a stop between the two never leaves a closed card
 * without its decision.
 */
const undo =
  (root: string, io: Io, took: Took) =>
  async (texts: LogTexts): Promise<Work> => {
    const d = copy.desk;
    const journal = await readJournal(root);
    if (journal.kind !== "ok") return refused(d.nothingToUndo);
    const changes = journal.journal.changes;
    const touches = (...kinds: string[]): boolean => changes.some((c) => kinds.includes(c.kind));
    // The founder's own yes, no or new week, taken back only where he gives it.
    if (touches("settled", "settled_desk", "item_done", "week") && !io.terminal) {
      return refused(d.undoNoTerminal);
    }
    const answered = changes.find((c) => c.kind === "settled_desk");
    if (answered?.kind === "settled_desk") return undoOnTheDesk(root, io, answered, took.settled);
    const started = changes.find((c) => c.kind === "week");
    if (started?.kind === "week") return undoWeek(root, started, texts);

    const desk = logValue(texts["desk.md"], "desk.md", parseDesk, []);
    const parked = logValue(texts["parked.md"], "parked.md", parseParked, []);
    const decisions = logValue(texts["decisions.md"], "decisions.md", parseDecisions, []);
    const planText = texts["plan.md"];
    const plan = planText === undefined ? undefined : parsePlan(planText, "upstairs/plan.md");
    for (const [kind, value] of [
      ["card", desk],
      ["idea", parked],
      ["decision", decisions],
      ["settled", decisions],
      ["plan_item", plan],
      ["item_done", plan],
    ] as const) {
      if (touches(kind) && value !== undefined && !value.ok) return withIssues(value.issues);
    }

    const onTheDesk = await undoOnDesk(root, io, changes, journal.journal.at, {
      cards: desk.ok ? desk.value : [],
      log: decisions.ok ? decisions.value : [],
    });
    if (onTheDesk !== undefined) {
      if (onTheDesk.kind === "refused") return onTheDesk.work;
      if (onTheDesk.kind === "unsure") {
        took.unsure = { id: onTheDesk.id, code: onTheDesk.code, added: onTheDesk.added };
        // No line here, and the journal stays: desk() syncs outside the lock, then says which.
        return refused();
      }
      took.decision = onTheDesk.decision;
      took.code = onTheDesk.code;
      // Nothing is written; the journal goes, as the local undo's does, so it works once.
      return {
        kind: "write",
        writes: [],
        journal: "drop",
        out: [],
        syncFailed: copy.sync.afterUndoFailed,
      };
    }

    let cards = desk.ok ? desk.value : [];
    let ideas: ParkedIdea[] = parked.ok ? parked.value : [];
    let log = decisions.ok ? [...decisions.value] : [];
    let week = plan?.ok ? plan.value : undefined;
    const out: string[] = [];
    const later: string[] = [];
    for (const change of changes) {
      if (change.kind === "card") {
        const now = cards.find((c) => c.code === change.after.code);
        if (now === undefined || !sameValue(now, change.after)) {
          return refused(d.changedSince(change.after.code));
        }
        cards = replaced(cards, change.before);
        out.push(d.reopened(change.after.code));
      } else if (change.kind === "idea") {
        const now = ideas.find((i) => i.id === change.after.id);
        if (now === undefined || !sameValue(now, change.after)) {
          return refused(d.changedSince(change.after.id));
        }
        ideas = ideas.map((i) => (i.id === change.before.id ? change.before : i));
        out.push(d.parkedAgain(change.after.id));
      } else if (change.kind === "decision") {
        const here = chosenNow(log, change.added, true);
        if (here === undefined) return refused(d.changedSince(change.added.id));
        if (await reachedDesk(root, here.id)) return refused(d.onDesk(here.id));
        log.pop();
        later.push(d.decisionBack(here.id));
      } else if (change.kind === "settled") {
        const back = await unsettled(root, log, change);
        if (!Array.isArray(back)) return back;
        log = back;
        later.push(copy.decide.waitsAgain(change.before.id));
      } else if (change.kind === "item_done") {
        const item = week?.items.find((i) => i.id === change.after.id);
        if (week === undefined || week.week_start !== change.week_start || item === undefined) {
          return refused(d.changedSince(change.after.id));
        }
        if (!sameValue(item, change.after)) return refused(d.changedSince(change.after.id));
        week = { ...week, items: week.items.map((i) => (i === item ? change.before : i)) };
        out.push(d.reopened(change.after.id));
      } else if (change.kind === "plan_item") {
        const item = week?.items.find((i) => i.id === change.added.id);
        if (week === undefined || week.week_start !== change.week_start || item === undefined) {
          return refused(d.changedSince(change.added.id));
        }
        if (!sameValue(item, change.added)) return refused(d.changedSince(change.added.id));
        week = { ...week, items: week.items.filter((i) => i.id !== change.added.id) };
        later.push(d.itemBack(change.added.id));
      }
    }

    const writes: [LogName, string][] = [];
    if (touches("card")) writes.push(["desk.md", deskText(cards)]);
    if (touches("idea")) {
      writes.push(["parked.md", rendered(ideas, "parked.md", renderParked, parseParked)]);
    }
    if (touches("decision", "settled")) {
      writes.push(["decisions.md", rendered(log, "decisions.md", renderDecisions, parseDecisions)]);
    }
    if (touches("plan_item", "item_done") && week !== undefined) {
      writes.push(["plan.md", rendered(week, "plan.md", renderPlan, parsePlan)]);
    }
    return { kind: "write", writes, journal: "drop", out: [...later, ...out] };
  };

/**
 * The Desk said the choice is not undoable. That is also what it says to a retry after it took
 * the choice back and the answer was lost, so one sync decides: when it went through and the
 * decision is no longer in decisions.md (by what it says, not its id), the Desk had discarded it, and the undo is done (the
 * journal goes). Otherwise the choice stays, as the Desk said.
 */
async function settleUnsure(
  root: string,
  io: Io,
  unsure: { id: string; code: string; added: Decision },
): Promise<number> {
  const synced = await syncAfterWrite(root, io, true, copy.sync.afterUndoFailed);
  const number = /^D([0-9]+)$/.exec(unsure.id)?.[1];
  // The id the choice has now: the settle sync may have renumbered it.
  let id = unsure.id;
  if (synced) {
    const text = await readLogOnce(root, io, "decisions.md");
    if (typeof text === "number") return text;
    const log = logValue(text, "decisions.md", parseDecisions, []);
    if (log.ok) {
      const same = contentMatches(log.value, unsure.added);
      if (same.length === 0 && number !== undefined) {
        await dropJournal(root);
        io.out(copy.desk.tookBackSynced(unsure.code, Number(number)));
        return 0;
      }
      if (same.length === 1 && same[0] !== undefined) id = same[0].id;
    }
  }
  io.err(copy.desk.onDesk(id));
  return 1;
}

/**
 * `upstairs desk`: lists the open cards (the default), or `done <code>`, `drop <code>
 * [--reason <reason>]`, `choose <code> <option>` and `undo`. Each write takes the folder's lock
 * and syncs after when this device is signed in.
 */
export async function desk(args: string[], io: Io): Promise<number> {
  const parsed = parseArgs(args, io);
  if (typeof parsed === "number") return parsed;
  if (parsed.sub === "help") {
    io.out(copy.desk.usage);
    return 0;
  }
  const root = await deskRoot(io);
  if (typeof root === "number") return root;
  switch (parsed.sub) {
    case "list":
      return list(root, io);
    case "done":
      return editLogs(root, io, done(parsed.code, io));
    case "drop":
      return editLogs(root, io, drop(parsed.code, parsed.reason, io));
    case "choose":
      return editLogs(root, io, choose(parsed.code, parsed.option, io));
    case "undo": {
      const took: Took = { settled: {} };
      const exit = await editLogs(root, io, undo(root, io, took));
      // After the sync that editLogs ran, so a sync that failed is told first and the line stands.
      if (exit === 0 && took.decision !== undefined && took.code !== undefined) {
        io.out(copy.desk.tookBackSynced(took.code, took.decision));
      }
      if (exit === 0 && took.settled.took !== undefined) {
        io.out(copy.decide.waitsAgain(took.settled.took));
      }
      if (took.unsure !== undefined) return settleUnsure(root, io, took.unsure);
      if (took.settled.unsure !== undefined) {
        return settleUnsureUndo(root, io, took.settled.unsure);
      }
      return exit;
    }
  }
}
