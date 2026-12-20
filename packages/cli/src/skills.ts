import { lstat, mkdir, readdir, readFile, rmdir, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { isSlug } from "@upstairs/core";
import { z } from "zod";
import { skillsDir } from "./io.ts";

/**
 * `"skipped"`: the target folder was not written by upstairs (no sidecar of
 * this skill) or a path on the way is a symlink or not a folder. The caller
 * reports it with `copy.leftAlone`; nothing was written.
 */
export type InstallResult = "installed" | "unchanged" | "missing" | "skipped";

/** Where installed skills live, relative to the project root (spec 6.3). */
export const AGENTS_SKILLS = ".agents/skills";
/** Where Claude Code loads project skills from; upstairs installs there too when it is detected. */
export const CLAUDE_SKILLS = ".claude/skills";
/** A folder upstairs installs skills into, relative to the project root, with `/`. */
export type SkillDir = typeof AGENTS_SKILLS | typeof CLAUDE_SKILLS;

/**
 * The file in each installed skill folder that marks it as written by upstairs
 * and lists the files upstairs wrote there. A verbatim SKILL.md cannot carry
 * the generated-file marker, so the marker lives next to it.
 */
export const SIDECAR = ".upstairs";

type Sidecar = { skill: string; files: string[] };

export function hasCode(error: unknown, ...codes: string[]): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    typeof error.code === "string" &&
    codes.includes(error.code)
  );
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch (error) {
    // ENOTDIR: a part of the path is a file, so the skill is not there.
    if (hasCode(error, "ENOENT", "ENOTDIR")) return false;
    throw error;
  }
}

export type Kind = "absent" | "dir" | "file" | "other";

/** What is at `path`, without following a symlink (a symlink is `"other"`). */
export async function kindOf(path: string): Promise<Kind> {
  try {
    const info = await lstat(path);
    if (info.isSymbolicLink()) return "other";
    if (info.isDirectory()) return "dir";
    return info.isFile() ? "file" : "other";
  } catch (error) {
    if (hasCode(error, "ENOENT")) return "absent";
    if (hasCode(error, "ENOTDIR")) return "other";
    throw error;
  }
}

/** A relative path inside the skill folder, with `/` between parts. */
function isSafeRelPath(path: string): boolean {
  if (path === "" || path.includes("\\") || path.includes("\0")) return false;
  const parts = path.split("/");
  if (parts.some((p) => p === "" || p === "." || p === "..")) return false;
  return path !== SIDECAR;
}

const SidecarSchema = z
  .object({
    skill: z.string(),
    files: z.array(z.string().refine(isSafeRelPath, "must be a path inside the skill folder")),
  })
  .strict();

/** Reads the sidecar JSON; `undefined` for anything that is not a sidecar of `skill`. */
function parseSidecar(text: string, skill: string): Sidecar | undefined {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return undefined;
  }
  const parsed = SidecarSchema.safeParse(data);
  if (!parsed.success || parsed.data.skill !== skill) return undefined;
  return { skill, files: parsed.data.files };
}

function renderSidecar(skill: string, files: Iterable<string>): string {
  return `${JSON.stringify({ skill, files: [...new Set(files)].sort() }, null, 2)}\n`;
}

/**
 * The files of one skill folder as `/`-separated paths relative to it, sorted.
 * Leaves out the skill's top-level `evals/` folder and `.DS_Store`, as
 * build.mjs does, and a top-level `.upstairs`. Symlinks and other special
 * entries are not copied.
 */
async function skillFiles(dir: string, rel = ""): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdir(join(dir, rel), { withFileTypes: true })) {
    const path = rel === "" ? entry.name : `${rel}/${entry.name}`;
    if (entry.isDirectory()) {
      if (rel === "" && entry.name === "evals") continue;
      files.push(...(await skillFiles(dir, path)));
    } else if (entry.isFile() && entry.name !== ".DS_Store" && path !== SIDECAR) {
      files.push(path);
    }
  }
  return files.sort();
}

/** A path on the way that upstairs does not write through: `link` when it is a symlink. */
export type Blocked = { path: string; link: boolean };

/**
 * The first part of `parts` below `base` that is not a real folder (or, for
 * the last part, not `last`), as a `/`-separated path relative to `base`;
 * `undefined` when every part is that or absent. A symlink always blocks.
 */
export async function blockedAt(
  base: string,
  parts: string[],
  last: Kind,
): Promise<Blocked | undefined> {
  for (let i = 0; i < parts.length; i++) {
    const path = join(base, ...parts.slice(0, i + 1));
    const kind = await kindOf(path);
    if (kind === "absent") return undefined;
    if (kind !== (i === parts.length - 1 ? last : "dir")) {
      return { path: parts.slice(0, i + 1).join("/"), link: await isLink(path) };
    }
  }
  return undefined;
}

async function isLink(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isSymbolicLink();
  } catch (error) {
    if (hasCode(error, "ENOENT", "ENOTDIR")) return false;
    throw error;
  }
}

/**
 * True when every part of `parts` below `base` is a real folder or absent,
 * and the last part is `last` or absent. No symlink anywhere on the way.
 */
async function isWritablePath(base: string, parts: string[], last: Kind): Promise<boolean> {
  return (await blockedAt(base, parts, last)) === undefined;
}

/** Removes the folders of `rel` inside `base` that are empty, deepest first. */
async function removeEmptyParents(base: string, rel: string): Promise<void> {
  const parts = rel.split("/").slice(0, -1);
  while (parts.length > 0) {
    try {
      await rmdir(join(base, ...parts));
    } catch (error) {
      if (hasCode(error, "ENOTEMPTY", "EEXIST", "ENOENT")) return;
      throw error;
    }
    parts.pop();
  }
}

type Ownership =
  | { kind: "absent" }
  | { kind: "ours"; sidecar: Sidecar; text: string }
  | { kind: "theirs" }
  | ({ kind: "blocked" } & Blocked);

/**
 * Who owns `<root>/<dir>/<name>`: nobody yet (`"absent"`), upstairs (a real
 * folder with a `.upstairs` sidecar for this skill), someone else (any other
 * folder), or nobody upstairs can write for (`"blocked"`: a symlink or a
 * non-folder on the way, or at the skill folder itself).
 */
async function ownership(root: string, name: string, dir: SkillDir): Promise<Ownership> {
  const blocked = await blockedAt(root, [...dir.split("/"), name], "dir");
  if (blocked !== undefined) return { kind: "blocked", ...blocked };
  const target = join(root, dir, name);
  if ((await kindOf(target)) !== "dir") return { kind: "absent" };
  if ((await kindOf(join(target, SIDECAR))) !== "file") return { kind: "theirs" };
  const text = await readFile(join(target, SIDECAR), "utf8");
  const sidecar = parseSidecar(text, name);
  return sidecar === undefined ? { kind: "theirs" } : { kind: "ours", sidecar, text };
}

/** The state of one skill in one skill folder, as `skillState` gives it. */
export type SkillState =
  | { kind: "installed"; owned: boolean }
  | { kind: "theirs" | "absent" }
  | ({ kind: "blocked" } & Blocked);

/**
 * The state of one skill in `dir` (`.agents/skills` unless named), as
 * `doctor` reports it. `installed`: `SKILL.md` is there (also behind a
 * symlink), and `owned` says whether upstairs wrote the folder. `theirs`: no
 * `SKILL.md`, and the folder is one upstairs leaves alone. `blocked`: no
 * `SKILL.md`, and `path` (`.claude`, `.claude/skills`, the skill folder, or
 * the same under `.agents`) is a symlink or not a folder, so upstairs cannot
 * install there. `absent`: no `SKILL.md`, and `installSkill` would write it.
 */
export async function skillState(
  root: string,
  name: string,
  dir: SkillDir = AGENTS_SKILLS,
): Promise<SkillState> {
  if (!isSlug(name)) return { kind: "absent" };
  const owner = await ownership(root, name, dir);
  if (await isFile(join(root, dir, name, "SKILL.md"))) {
    return { kind: "installed", owned: owner.kind === "ours" };
  }
  if (owner.kind === "blocked") return owner;
  return { kind: owner.kind === "theirs" ? "theirs" : "absent" };
}

/**
 * Copies the shipped skill `<from>/<name>/` to `<root>/<dir>/<name>/`, where
 * `dir` is `.agents/skills` unless named. Both folders follow the same rules.
 *
 * Upstairs writes only into a folder it owns: one that does not exist yet, or
 * one that holds a `.upstairs` sidecar for this skill. Any other folder, and
 * any symlink on the way (`.agents` or `.claude`, its `skills`, the skill
 * folder, a file or subfolder in it), gives `"skipped"` and writes nothing.
 *
 * In a folder it owns it writes only the files that differ, deletes the files
 * the sidecar lists that the skill no longer ships, and leaves other files
 * alone. A second run gives `"unchanged"`. A name that is not a slug, or a
 * folder without `SKILL.md`, gives `"missing"` and writes nothing.
 */
export async function installSkill(
  root: string,
  name: string,
  from: string = skillsDir(),
  dir: SkillDir = AGENTS_SKILLS,
): Promise<InstallResult> {
  if (!isSlug(name)) return "missing";
  const source = join(from, name);
  if (!(await isFile(join(source, "SKILL.md")))) return "missing";
  const files = await skillFiles(source);

  const owner = await ownership(root, name, dir);
  if (owner.kind === "theirs" || owner.kind === "blocked") return "skipped";
  const target = join(root, dir, name);
  const previous: Sidecar = owner.kind === "ours" ? owner.sidecar : { skill: name, files: [] };
  const currentSidecar = owner.kind === "ours" ? owner.text : undefined;

  const shipped = new Set(files);
  const stale = previous.files.filter((f) => !shipped.has(f));
  for (const rel of [...files, ...stale]) {
    if (!(await isWritablePath(target, rel.split("/"), "file"))) return "skipped";
  }

  // The sidecar is written first and lists every file that may be in the
  // folder, so a run that stops halfway leaves a folder upstairs still owns.
  const union = renderSidecar(name, [...previous.files, ...files]);
  const final = renderSidecar(name, files);
  let wrote = false;
  if (currentSidecar !== union) {
    await mkdir(target, { recursive: true });
    await writeFile(join(target, SIDECAR), union);
    wrote = true;
  }
  for (const rel of files) {
    const content = await readFile(join(source, rel));
    const path = join(target, rel);
    if ((await kindOf(path)) === "file" && (await readFile(path)).equals(content)) continue;
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content);
    wrote = true;
  }
  for (const rel of stale) {
    if ((await kindOf(join(target, rel))) !== "file") continue;
    await unlink(join(target, rel));
    await removeEmptyParents(target, rel);
    wrote = true;
  }
  if (union !== final) {
    await writeFile(join(target, SIDECAR), final);
    wrote = true;
  }
  return wrote ? "installed" : "unchanged";
}

/** The names of the skill folders under `from` that hold a `SKILL.md`, sorted. */
export async function shippedSkills(from: string = skillsDir()): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(from, { withFileTypes: true });
  } catch (error) {
    if (hasCode(error, "ENOENT", "ENOTDIR")) return [];
    throw error;
  }
  const names: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !isSlug(entry.name)) continue;
    if (await isFile(join(from, entry.name, "SKILL.md"))) names.push(entry.name);
  }
  return names.sort();
}
