// `init` lists the founder's existing setup in upstairs/memory/setup.md (week-2 plan, Task 2;
// the founder's option B, 2026-12-18, without headings since 21:34). For each file: its path,
// its kind and how many rule lines it holds; for each skill, the safety check's result. No text
// from the files is copied, headings included: memory files sync to the cloud and every
// connected tool can search them, and these files may hold internals or keys. A file or folder
// name that looks like a key is replaced. The interview reads the files themselves on the
// founder's machine and proposes up to five rules; only the founder's yes makes one a decision
// (principle 4). Nothing here writes outside setup.md, and setup.md is rewritten only when
// upstairs wrote it and the founder did not edit it.
//
// Each line of setup.md is a memory fact with no origin of its own: parentheses in a path
// become square brackets and HTML comment openers are broken, so no path can pose as a
// founder's line or carry an upstairs marker, and no line reaches a brief (briefs take dated
// lines only). No line holds a command, so no founder text can become one.

import { randomBytes } from "node:crypto";
import { lstat, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { checkSkill, parseMemory, renderMemory } from "@upstairs/core";
import { NESTED_IMPORT, ROOT_IMPORT } from "./claude-md.ts";
import { copy } from "./copy.ts";
import { today } from "./folder-write.ts";
import { MARKER, outsideSection } from "./generate.ts";
import type { Io } from "./io.ts";
import { Fences, eachLine } from "./markdown.ts";
import { readSkillFolder } from "./skill-folder.ts";
import {
  AGENTS_SKILLS,
  CLAUDE_SKILLS,
  kindOf,
  skillState,
  type Kind,
  type SkillDir,
} from "./skills.ts";
import { oneLine } from "./text.ts";

export const SETUP_PATH = "upstairs/memory/setup.md";
/** The largest file read, in bytes; a larger one is named and left alone. */
export const MAX_FILE_BYTES = 64 * 1024;
/** The most files and skill folders listed; past it, setup.md says so. */
export const MAX_FILES = 200;
/** The most characters of a path shown; a longer one keeps its end. */
const PATH_CHARS = 120;
/** How deep the rules folder is walked, and the most names read from one folder. */
const MAX_DEPTH = 5;
const MAX_NAMES = 1_000;

export type SetupEntry =
  | { path: string; kind: "rules" | "agent"; lines: number }
  | { path: string; kind: "skill"; verdict: "pass" | "caution" | "refuse" | "unread" }
  | { path: string; kind: "left"; reason: "link" | "notFolder" | "large" | "unreadable" };

type LeftReason = (SetupEntry & { kind: "left" })["reason"];

export type SetupRead = { entries: SetupEntry[]; stopped: boolean };

// The shapes of a key or a token. A file or folder name that matches is replaced.
const KEY = [
  /\bsk-[A-Za-z0-9_-]{12,}/,
  /\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{16,}/,
  /\bA(?:KIA|SIA)[0-9A-Z]{16}\b/,
  /\bxox[abprs]-[A-Za-z0-9-]{8,}/,
  /-----BEGIN/,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/,
  /[A-Za-z0-9+/_=-]{32,}/,
];

/** Text from a founder's file, safe as part of a memory line (see the header). */
function safe(text: string): string {
  return oneLine(text).replaceAll("(", "[").replaceAll(")", "]").replaceAll("<!--", "< !--");
}

const HEADING = /^ {0,3}#{1,6}(?:[ \t]|$)/;

/** The rule lines: text lines outside frontmatter, comments, code blocks and headings. */
function ruleLines(text: string, dropped: readonly string[]): number {
  let lines = 0;
  const fences = new Fences();
  let front = false;
  let first = true;
  let comment = false;
  for (const { line } of eachLine(text)) {
    if (first && line.trim() === "---") {
      front = true;
      first = false;
      continue;
    }
    first = false;
    if (front) {
      if (line.trim() === "---") front = false;
      continue;
    }
    if (comment) {
      if (line.includes("-->")) comment = false;
      continue;
    }
    if (!fences.outside(line)) continue;
    const trimmed = line.trim();
    if (trimmed.startsWith("<!--")) {
      if (!trimmed.includes("-->", 4)) comment = true;
      continue;
    }
    if (trimmed === "" || dropped.includes(trimmed) || HEADING.test(line)) continue;
    lines++;
  }
  return lines;
}

/** `kindOf` that names a path it cannot look at as unreadable instead of stopping init. */
async function kindAt(path: string): Promise<Kind | "unreadable"> {
  try {
    return await kindOf(path);
  } catch {
    return "unreadable";
  }
}

/** Reads the setup files the plan names, in a fixed order. Writes nothing. */
export async function readSetup(root: string): Promise<SetupRead> {
  const entries: SetupEntry[] = [];
  let stopped = false;
  const room = (): boolean => {
    if (entries.length < MAX_FILES) return true;
    stopped = true;
    return false;
  };
  const left = (path: string, reason: LeftReason): void => {
    if (room()) entries.push({ path, kind: "left", reason });
  };

  /** A file: named when it is a link, too large or unreadable; else its outline. */
  async function file(
    rel: string,
    kind: "rules" | "agent",
    prepare: (text: string) => string | undefined,
    dropped: readonly string[] = [],
  ): Promise<void> {
    const what = await kindAt(join(root, rel));
    if (what === "absent" || what === "dir") return;
    if (what === "unreadable") return left(rel, "unreadable");
    if (what !== "file") return left(rel, "link");
    if (!room()) return;
    let text: string;
    try {
      if ((await lstat(join(root, rel))).size > MAX_FILE_BYTES) return left(rel, "large");
      text = await readFile(join(root, rel), "utf8");
    } catch {
      return left(rel, "unreadable");
    }
    const own = prepare(text);
    if (own === undefined) return;
    const lines = ruleLines(own, dropped);
    if (lines === 0) return;
    entries.push({ path: rel, kind, lines });
  }

  /** A folder on the way: true when it can be walked; else it is named once. */
  async function folder(rel: string): Promise<boolean> {
    const what = await kindAt(join(root, rel));
    if (what === "dir") return true;
    if (what === "absent") return false;
    if (what === "unreadable") left(rel, "unreadable");
    else if (what === "file") left(rel, "notFolder");
    else left(rel, "link");
    return false;
  }

  /** The names in a folder, sorted, at most MAX_NAMES, or none when it cannot be listed. */
  async function names(rel: string): Promise<string[]> {
    try {
      const all = await readdir(join(root, rel));
      if (all.length > MAX_NAMES) stopped = true;
      return all.sort().slice(0, MAX_NAMES);
    } catch {
      return [];
    }
  }

  async function mdcFiles(rel: string, depth: number): Promise<void> {
    for (const name of await names(rel)) {
      if (!room()) return;
      const path = `${rel}/${name}`;
      const what = await kindAt(join(root, path));
      if (what === "dir") {
        if (depth < MAX_DEPTH) await mdcFiles(path, depth + 1);
      } else if (name.endsWith(".mdc")) {
        await file(path, "rules", (t) => t);
      }
    }
  }

  async function skills(dir: SkillDir): Promise<void> {
    if (!(await folder(dir))) return;
    for (const name of await names(dir)) {
      if (!room()) return;
      const path = `${dir}/${name}`;
      const what = await kindAt(join(root, path));
      if (what === "absent" || what === "file") continue;
      if (what === "unreadable") {
        left(path, "unreadable");
        continue;
      }
      try {
        const state = await skillState(root, name, dir);
        if (state.kind === "installed" && state.owned) continue;
      } catch {
        left(path, "unreadable");
        continue;
      }
      if (what !== "dir") {
        left(path, "link");
        continue;
      }
      if ((await kindAt(join(root, path, "SKILL.md"))) !== "file") continue;
      const read = await readSkillFolder(join(root, path));
      const verdict = read.ok
        ? checkSkill({ folder: read.name, files: read.files }).verdict
        : "unread";
      entries.push({ path, kind: "skill", verdict });
    }
  }

  await file("AGENTS.md", "rules", (t) => {
    try {
      return outsideSection(t);
    } catch {
      return undefined; // a broken section: init has refused already and says how to fix it
    }
  });
  await file("CLAUDE.md", "rules", (t) => t, ROOT_IMPORT.accepted);
  const claude = await folder(".claude");
  if (claude) await file(".claude/CLAUDE.md", "rules", (t) => t, NESTED_IMPORT.accepted);
  await file(".cursorrules", "rules", (t) => t);
  if ((await folder(".cursor")) && (await folder(".cursor/rules"))) {
    await mdcFiles(".cursor/rules", 1);
  }
  if (claude && (await folder(".claude/agents"))) {
    for (const name of await names(".claude/agents")) {
      if (!name.endsWith(".md")) continue;
      await file(`.claude/agents/${name}`, "agent", (t) =>
        t.split("\n").some((l) => l.replace(/\r$/, "") === MARKER) ? undefined : t,
      );
    }
  }
  if (await folder(".agents")) await skills(AGENTS_SKILLS);
  if (claude) await skills(CLAUDE_SKILLS);
  return { entries, stopped };
}

/** A path as setup.md shows it: safe, a name that looks like a key replaced, a long one cut. */
function shownPath(path: string): string {
  const parts = path
    .split("/")
    .map((part) => (KEY.some((re) => re.test(part)) ? copy.setupImport.nameLeftOut : part));
  const whole = safe(parts.join("/"));
  return whole.length <= PATH_CHARS ? whole : `…${whole.slice(-(PATH_CHARS - 1))}`;
}

/** The line of one entry. */
function entryLine(entry: SetupEntry): string {
  const s = copy.setupImport;
  const path = shownPath(entry.path);
  if (entry.kind === "skill") return s.skill(path, entry.verdict);
  if (entry.kind === "left") return s.left(path, entry.reason);
  return entry.kind === "rules" ? s.rules(path, entry.lines) : s.agent(path, entry.lines);
}

/**
 * The body of setup.md: the intro, one line per entry, and a stop line when the limit hit. At
 * most MAX_FILES lines of about PATH_CHARS + 110 characters: well inside the sync bound
 * (BOUNDS.body, 100,000).
 */
export function setupFacts(read: SetupRead): string {
  const s = copy.setupImport;
  const lines = [s.intro, "", ...read.entries.map(entryLine)];
  if (read.entries.length === 0) lines.push(s.none);
  if (read.stopped) lines.push(s.stopped(read.entries.length));
  return `${lines.join("\n")}\n`;
}

/** The shapes of the lines `setupFacts` writes after its intro. */
const OWN_LINE = /^- .+: (?:rules file, |agent file, |skill, |left alone, ).*\.$/;
const STOP_LINE = /^- upstairs stopped after \d+ files and read no more\.$/;

/** True when `facts` are as upstairs wrote them: its intro, then only its own line shapes. */
function isOwn(facts: string): boolean {
  const s = copy.setupImport;
  const [intro, blank, ...rest] = facts.replace(/\n$/, "").split("\n");
  if (intro !== s.intro || blank !== "") return false;
  return rest.every((line) => OWN_LINE.test(line) || line === s.none || STOP_LINE.test(line));
}

async function writeAtomic(path: string, data: string): Promise<void> {
  const temp = join(
    dirname(path),
    `.${basename(path)}.upstairs-${process.pid}-${randomBytes(4).toString("hex")}.tmp`,
  );
  try {
    await writeFile(temp, data, { flag: "wx" });
    await rename(temp, path);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}

export type SetupWrite =
  | { kind: "wrote"; count: number }
  | { kind: "unchanged" }
  | { kind: "none" }
  | { kind: "left"; path: string };

/**
 * Writes setup.md when the setup it lists changed. Same facts as on disk: the file, and its
 * `updated` date, stay as they are. No setup and no setup.md yet: nothing is written. A
 * setup.md that upstairs did not write, that the founder edited or that does not read is left
 * alone, and so is a `upstairs/memory` or a setup.md that is a symlink or not a file.
 */
export async function writeSetup(root: string, io: Io): Promise<SetupWrite> {
  const read = await readSetup(root);
  const path = join(root, SETUP_PATH);
  const memory = dirname(path);
  const memoryKind = await kindAt(memory);
  if (memoryKind !== "absent" && memoryKind !== "dir") {
    return { kind: "left", path: "upstairs/memory" };
  }
  const existing = await kindAt(path);
  if (existing !== "absent" && existing !== "file") return { kind: "left", path: SETUP_PATH };
  if (read.entries.length === 0 && existing === "absent") return { kind: "none" };

  const facts = setupFacts(read);
  if (existing === "file") {
    const parsed = parseMemory(await readFile(path, "utf8"), SETUP_PATH);
    if (!parsed.ok || !isOwn(parsed.value.facts)) return { kind: "left", path: SETUP_PATH };
    if (parsed.value.facts === facts) return { kind: "unchanged" };
  }
  await mkdir(memory, { recursive: true });
  const text = renderMemory({ slug: "setup", title: "Setup", updated: today(io), facts });
  await writeAtomic(path, text);
  return { kind: "wrote", count: read.entries.length };
}
