import { isRealDate } from "./log.ts";
import { fail, ok, type Issue, type Result } from "./result.ts";
import type { ConflictNote, Winner } from "./sync/merge.ts";

// upstairs/sync-conflicts.md, the local log of sync's conflicts (call 354).
// One entry per conflict: a `## <date> · <record>` heading, a `won:` line
// naming the side that won, the note's message, and the losing version in a
// fenced block when there is one. It is never synced and makes no Desk card.

/** The file in `upstairs/`. */
export const CONFLICTS_FILE = "sync-conflicts.md";
const PATH = `upstairs/${CONFLICTS_FILE}`;
const TITLE = "# Sync conflicts";

/** One entry of the log: a merge note and the date it was written. */
export type ConflictEntry = ConflictNote & { date: string };

const HEADING = /^## (\d{4}-\d{2}-\d{2}) · (.+)$/;
const WON = /^won: (database|files)$/;
const FENCE = /^(`{3,})$/;

/** The fence for a block: three backticks, or one more than the longest run in the text. */
function fenceFor(text: string): string {
  let longest = 0;
  for (const run of text.match(/`+/g) ?? []) longest = Math.max(longest, run.length);
  return "`".repeat(Math.max(3, longest + 1));
}

/** Why an entry would not read back as itself, or `undefined`. */
function entryIssue(e: ConflictEntry): string | undefined {
  if (!isRealDate(e.date)) return `${e.date} is not a real date`;
  if (e.record === "" || e.record.includes("\n") || e.record !== e.record.trim())
    return "the record must be one line without spaces at its ends";
  if (e.won !== "database" && e.won !== "files") return "won must be database or files";
  const lines = e.message.split("\n");
  if (e.message === "" || lines.some((l) => l.trim() === ""))
    return "the message must be one paragraph";
  if (lines.some((l) => l.startsWith("## ") || l.startsWith("```") || l !== l.trimEnd()))
    return "a message line may not start with ## or ``` or end with a space";
  if (e.message.includes("\r")) return "the message may not hold a carriage return";
  if (e.lost?.includes("\r\n")) return "the losing version may not hold CRLF line ends";
  return undefined;
}

function renderEntry(e: ConflictEntry): string {
  const bad = entryIssue(e);
  if (bad !== undefined) throw new Error(`${PATH}: ${e.record}: ${bad}`);
  const lines = [`## ${e.date} · ${e.record}`, `won: ${e.won}`, "", e.message];
  if (e.lost !== undefined) {
    const fence = fenceFor(e.lost);
    lines.push("", fence, e.lost, fence);
  }
  return `${lines.join("\n")}\n`;
}

/** The whole log. Throws on an entry it would not read back: a caller bug, not file content. */
export function renderConflicts(entries: readonly ConflictEntry[]): string {
  if (entries.length === 0) return `${TITLE}\n`;
  return `${TITLE}\n\n${entries.map(renderEntry).join("\n")}`;
}

/**
 * The log with `entries` at its end. The text before them stays as it is,
 * a founder's own lines included; with no log yet, a new one starts.
 */
export function appendConflicts(
  existing: string | undefined,
  entries: readonly ConflictEntry[],
): string {
  if (existing === undefined || existing.trim() === "") return renderConflicts(entries);
  if (entries.length === 0) return existing;
  return `${existing.trimEnd()}\n\n${entries.map(renderEntry).join("\n")}`;
}

/** Reads the log. */
export function parseConflicts(text: string, path: string): Result<ConflictEntry[]> {
  const lines = text
    .replace(/^\uFEFF/, "")
    .replace(/\r\n/g, "\n")
    .split("\n");
  if (lines[0]?.trimEnd() !== TITLE) return fail(path, `line 1: the file must start with ${TITLE}`);
  const issues: Issue[] = [];
  const entries: ConflictEntry[] = [];
  const at = (n: number, message: string): void => {
    issues.push({ path, message: `line ${n + 1}: ${message}` });
  };

  let n = 1;
  const skipBlank = (): void => {
    while (n < lines.length && lines[n] === "") n++;
  };
  skipBlank();
  while (n < lines.length) {
    const heading = HEADING.exec((lines[n] as string).trimEnd());
    if (!heading) {
      at(n, "an entry must start with a heading like ## 2026-11-21 · decisions.md D7");
      // Go on at the next heading.
      n++;
      while (n < lines.length && !(lines[n] as string).startsWith("## ")) n++;
      continue;
    }
    const [, date = "", record = ""] = heading;
    if (!isRealDate(date)) at(n, `${date} is not a real date`);
    n++;
    const won = WON.exec(lines[n] ?? "");
    if (!won) {
      at(n, "the line after the heading must be won: database or won: files");
      while (n < lines.length && !(lines[n] as string).startsWith("## ")) n++;
      continue;
    }
    n++;
    if (lines[n] !== "") at(n, "a blank line must follow the won: line");
    n++;
    const message: string[] = [];
    while (n < lines.length && lines[n] !== "" && !FENCE.test(lines[n] as string)) {
      message.push(lines[n] as string);
      n++;
    }
    if (message.length === 0) at(n, "the entry needs a message");
    const entry: ConflictEntry = {
      date,
      record,
      won: won[1] as Winner,
      message: message.join("\n"),
    };
    skipBlank();
    const open = FENCE.exec(lines[n] ?? "");
    if (open) {
      const fence = open[1] as string;
      const start = n;
      const body: string[] = [];
      n++;
      while (n < lines.length && lines[n] !== fence) {
        body.push(lines[n] as string);
        n++;
      }
      if (n >= lines.length) {
        at(start, "the block has no closing fence");
        break;
      }
      entry.lost = body.join("\n");
      n++;
      skipBlank();
    }
    if (n < lines.length && !(lines[n] as string).startsWith("## ")) {
      at(n, "only a heading may follow an entry's block");
      while (n < lines.length && !(lines[n] as string).startsWith("## ")) n++;
    }
    entries.push(entry);
  }
  return issues.length > 0 ? { ok: false, issues } : ok(entries);
}
