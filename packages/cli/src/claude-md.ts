// Claude Code reads AGENTS.md by itself only when the project has no
// CLAUDE.md. With a CLAUDE.md it needs the import line `@AGENTS.md` there
// (imports resolve relative to the importing file). CLAUDE.md is the
// founder's file: the one change upstairs ever makes is that line on top.

import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { Fences, eachLine } from "./markdown.ts";
import { hasCode, kindOf } from "./skills.ts";

/** The line upstairs writes into one place, and the spellings that count as it. */
export type ImportLine = { line: string; accepted: readonly string[] };

/** `./CLAUDE.md` sits next to AGENTS.md. */
export const ROOT_IMPORT: ImportLine = {
  line: "@AGENTS.md",
  accepted: ["@AGENTS.md", "@./AGENTS.md"],
};
/** `./.claude/CLAUDE.md` is one folder down. */
export const NESTED_IMPORT: ImportLine = {
  line: "@../AGENTS.md",
  accepted: ["@../AGENTS.md", "@./../AGENTS.md"],
};

export const CLAUDE_FILE = "CLAUDE.md";
export const NESTED_CLAUDE_FILE = ".claude/CLAUDE.md";
/** The founder's private instructions; with it, Claude Code does not read AGENTS.md by itself. */
export const CLAUDE_LOCAL_FILE = "CLAUDE.local.md";

// The texts here are `latin1` strings, one character per byte, so every byte
// of a file that is not UTF-8 survives. The UTF-8 byte order mark is EF BB BF.
const BOM = "\u00ef\u00bb\u00bf";
const FRONT_OPEN = /^---[ \t]*$/;
const FRONT_CLOSE = /^(---|\.\.\.)[ \t]*$/;
const COMMENT_OPEN = /^ {0,3}<!--/;
const TRAILING = /[ \t]+$/;

/**
 * Where the founder's text starts: `bom` is the length of a leading byte
 * order mark, `body` the offset after a front matter block (a first line
 * `---`, up to the next `---` or `...` line), or `bom` when there is none.
 */
function layout(text: string): { bom: number; body: number } {
  const bom = text.startsWith(BOM) ? BOM.length : 0;
  let first = true;
  for (const { start, line } of eachLine(text, bom)) {
    if (first) {
      if (!FRONT_OPEN.test(line)) break;
      first = false;
    } else if (FRONT_CLOSE.test(line)) {
      const end = text.indexOf("\n", start);
      return { bom, body: end === -1 ? text.length : end + 1 };
    }
  }
  return { bom, body: bom };
}

/**
 * True when `text` has a line that is one of `accepted`, as a whole line
 * (trailing spaces, tabs and a `\r` allowed), outside the front matter, a
 * fenced code block and an HTML comment block (Claude Code drops those).
 */
export function hasImport(text: string, accepted: readonly string[]): boolean {
  const fences = new Fences();
  let comment = false;
  for (const { line } of eachLine(text, layout(text).body)) {
    if (comment) {
      comment = !line.includes("-->");
    } else if (!fences.outside(line)) {
      continue;
    } else if (COMMENT_OPEN.test(line)) {
      comment = !line.slice(line.indexOf("<!--") + 4).includes("-->");
    } else if (accepted.includes(line.replace(TRAILING, ""))) {
      return true;
    }
  }
  return false;
}

/**
 * `text` with `line` and one blank line on top: after a byte order mark and
 * a front matter block, before everything else. Uses the file's line ending
 * (`\r\n` when its first line ends so) and keeps every other byte.
 */
export function withImport(text: string, line: string): string {
  const { bom, body } = layout(text);
  const newline = text.indexOf("\n");
  const eol = newline > 0 && text[newline - 1] === "\r" ? "\r\n" : "\n";
  const before = text.slice(0, body);
  const rest = text.slice(body);
  // Front matter whose closing line is the last line, without a newline.
  const lead = body > bom && !before.endsWith("\n") ? eol : "";
  return `${before}${lead}${line}${eol}${rest === "" ? "" : eol}${rest}`;
}

/** Text upstairs can put an ASCII line into: not UTF-16 or UTF-32, no NUL byte. */
function isText(bytes: Buffer): boolean {
  const utf16 =
    (bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff);
  return !utf16 && !bytes.includes(0);
}

type Read = { kind: "absent" } | { kind: "leftAlone" } | { kind: "text"; text: string };

/** Reads a regular file as `latin1`; a symlink, a folder or a file it cannot read is `leftAlone`. */
async function readText(path: string): Promise<Read> {
  const kind = await kindOf(path);
  if (kind === "absent") return { kind };
  if (kind !== "file") return { kind: "leftAlone" };
  let bytes: Buffer;
  try {
    bytes = await readFile(path);
  } catch (error) {
    if (hasCode(error, "ENOENT")) return { kind: "absent" };
    if (hasCode(error, "EACCES", "EPERM")) return { kind: "leftAlone" };
    throw error;
  }
  return isText(bytes) ? { kind: "text", text: bytes.toString("latin1") } : { kind: "leftAlone" };
}

/**
 * The state of Claude Code's project instructions, worked out without
 * writing. `none`: no CLAUDE.md in either place. `imports`: the file at
 * `path` imports AGENTS.md. `lacks`: it does not, and `next` is the file with
 * `line` on top (a `latin1` string). `leftAlone`: a symlink, a folder or a
 * file upstairs cannot read.
 */
export type ClaudeImport =
  | { kind: "none" }
  | { kind: "imports" | "leftAlone"; path: string }
  | { kind: "lacks"; path: string; line: string; next: string };

async function check(
  root: string,
  rel: string,
  wanted: ImportLine,
): Promise<ClaudeImport | undefined> {
  const read = await readText(join(root, rel));
  if (read.kind === "absent") return undefined;
  if (read.kind === "leftAlone") return { kind: "leftAlone", path: rel };
  // AGENTS.md as a symlink or hard link to this file: Claude Code reads it already.
  if (hasImport(read.text, wanted.accepted) || (await isAgentsFile(root, rel))) {
    return { kind: "imports", path: rel };
  }
  return { kind: "lacks", path: rel, line: wanted.line, next: withImport(read.text, wanted.line) };
}

/** True when `<root>/AGENTS.md`, symlinks followed, is the file at `<root>/<rel>`. */
async function isAgentsFile(root: string, rel: string): Promise<boolean> {
  try {
    const [agents, claude] = await Promise.all([
      stat(join(root, "AGENTS.md")),
      stat(join(root, rel)),
    ]);
    // Some file systems give every file inode 0; then nothing is known.
    return agents.ino !== 0 && agents.dev === claude.dev && agents.ino === claude.ino;
  } catch (error) {
    if (hasCode(error, "ENOENT", "ENOTDIR", "ELOOP", "EACCES")) return false;
    throw error;
  }
}

/** True when something is at `path`, following symlinks. */
async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if (hasCode(error, "ENOENT", "ENOTDIR")) return false;
    throw error;
  }
}

/**
 * Finds Claude Code's project instructions: `./CLAUDE.md` when anything is
 * there, else `./.claude/CLAUDE.md`. A `.claude` that is a symlink is not
 * followed; a CLAUDE.md behind it is `leftAlone`.
 */
export async function claudeImport(root: string): Promise<ClaudeImport> {
  const top = await check(root, CLAUDE_FILE, ROOT_IMPORT);
  if (top !== undefined) return top;
  const dot = await kindOf(join(root, ".claude"));
  if (dot === "dir")
    return (await check(root, NESTED_CLAUDE_FILE, NESTED_IMPORT)) ?? { kind: "none" };
  if (dot === "other" && (await exists(join(root, NESTED_CLAUDE_FILE)))) {
    return { kind: "leftAlone", path: NESTED_CLAUDE_FILE };
  }
  return { kind: "none" };
}

/**
 * `CLAUDE.local.md` at the root: `absent`, `imports` when it has the import
 * line as `hasImport` reads it, else `lacks`. Read as `readText` reads
 * CLAUDE.md: a symlink, a folder, another special file or a file upstairs
 * cannot read is `leftAlone`. Read only; upstairs never writes it.
 */
export async function localImport(
  root: string,
): Promise<"absent" | "imports" | "lacks" | "leftAlone"> {
  const read = await readText(join(root, CLAUDE_LOCAL_FILE));
  if (read.kind !== "text") return read.kind;
  return hasImport(read.text, ROOT_IMPORT.accepted) ? "imports" : "lacks";
}
