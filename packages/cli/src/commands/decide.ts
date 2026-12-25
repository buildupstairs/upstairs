import { realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { appendDecision, parseDecisions, renderDecisions, type SettleAction } from "@upstairs/core";
import { copy } from "../copy.ts";
import {
  deskRoot,
  editLogs,
  logValue,
  refused,
  rendered,
  stamp,
  today,
  withIssues,
  type LogTexts,
  type Work,
} from "../folder-write.ts";
import type { Io } from "../io.ts";
import { kindOf } from "../skills.ts";
import { settle } from "./settle.ts";

// `npx upstairs decide --rule <file> '<text>'` (the founder's option (a), 2026-12-19, against
// decisions 429 and 151/153). The founder records a rule from one of the project's files as a
// company decision: origin `rule`, the file's path from the project root as its source, and
// `confirmed: founder`, dated today. The interview skill prints these commands for the rules the
// founder kept; it never writes decisions.md itself.
//
// Only the founder runs it (principle 4). Without a terminal on stdin it refuses: an assistant's
// ordinary shell (a pipe, as Claude Code's and CI's) runs commands without one; an assistant that
// drives a terminal of its own (tmux, script, a pty) is not stopped by it. With the agent rules'
// line "Never run upstairs desk choose or upstairs decide", it stops a well-behaved assistant, not
// a hostile one, which can also write decisions.md (as decision 429 says of desk choose). The write
// goes through the folder's lock and journal like desk choose's, so `npx upstairs desk undo` takes
// it back until it syncs.
//
// `npx upstairs decide D4 --confirm` and `--discard` answer a decision a tool reported (settle.ts),
// with the same terminal rule.

/** True when `rel`, a path relative to the project root, leaves it or is the root itself. */
function outside(rel: string): boolean {
  return rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel);
}

type Parsed = { file: string; text: string } | { id: string; action: SettleAction } | "help";

const DECISION_ID = /^[Dd][1-9][0-9]{0,9}$/;

function parseArgs(args: string[]): Parsed | undefined {
  if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) return "help";
  const [flag, file, text, ...rest] = args;
  if (flag !== undefined && DECISION_ID.test(flag)) {
    if ((file !== "--confirm" && file !== "--discard") || text !== undefined) return undefined;
    return { id: flag.toUpperCase(), action: file === "--confirm" ? "confirm" : "discard" };
  }
  if (flag !== "--rule" || file === undefined || text === undefined || rest.length > 0) {
    return undefined;
  }
  return { file, text };
}

/**
 * The decision for `text` from the file at `file`, as the folder's lock hands its texts over:
 * appended after every entry already there, which stay as they are (decision 761).
 */
const record =
  (source: string, text: string, io: Io) =>
  (texts: LogTexts): Work => {
    const log = logValue(texts["decisions.md"], "decisions.md", parseDecisions, []);
    if (!log.ok) return withIssues(log.issues);
    // The same rule from the same file once: a twin would add nothing and confuse desk undo.
    const twin = log.value.find(
      (e) => e.origin === "rule" && e.source === source && e.text === text,
    );
    if (twin !== undefined) return refused(copy.decide.already(twin.id, source));
    const appended = appendDecision(log.value, {
      date: today(io),
      origin: "rule",
      source,
      confirmed: "founder",
      text,
    });
    if (!appended.ok) return withIssues(appended.issues);
    const added = appended.value.at(-1);
    if (added === undefined) throw new Error("appendDecision added nothing");
    return {
      kind: "write",
      writes: [
        ["decisions.md", rendered(appended.value, "decisions.md", renderDecisions, parseDecisions)],
      ],
      journal: { version: 1, at: stamp(io), changes: [{ kind: "decision", added }] },
      out: [copy.decide.recorded(added.id, source), copy.desk.undoHint],
      syncedHint: copy.decide.synced(added.id),
    };
  };

export async function decide(args: string[], io: Io): Promise<number> {
  const d = copy.decide;
  const parsed = parseArgs(args);
  if (parsed === "help") {
    io.out(d.usage);
    return 0;
  }
  if (parsed === undefined) {
    io.err(d.usage);
    return 2;
  }
  if (!io.terminal) {
    io.err(d.noTerminal);
    return 1;
  }
  if ("id" in parsed) {
    const project = await deskRoot(io);
    return typeof project === "number" ? project : settle(project, io, parsed.id, parsed.action);
  }
  const text = parsed.text.trim();
  if (text === "" || /[\r\n]/.test(text)) {
    io.err(d.oneLine);
    return 1;
  }
  const root = await deskRoot(io);
  if (typeof root === "number") return root;

  // The source as a path from the project root, inside it, to a regular file: no symlink, and
  // no folder on the way that leads out of the project.
  const path = resolve(io.cwd, parsed.file);
  const rel = relative(root, path);
  if (outside(rel)) {
    io.err(d.outside(parsed.file));
    return 1;
  }
  try {
    if ((await kindOf(path)) !== "file") {
      io.err(d.notAFile(parsed.file));
      return 1;
    }
    if (outside(relative(await realpath(root), await realpath(path)))) {
      io.err(d.outside(parsed.file));
      return 1;
    }
  } catch {
    io.err(d.notAFile(parsed.file));
    return 1;
  }
  const source = rel.split(sep).join("/");
  return editLogs(root, io, record(source, text, io));
}
