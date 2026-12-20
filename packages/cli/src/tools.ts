// Which of the founder's AI tools are on this machine, so `init` and `team apply` can print
// the one line that connects each to `upstairs mcp` (P2c, decisions 755, 759). Detection only
// looks whether a file or folder exists: it reads no tool's configuration and writes nothing.
import { stat } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { CLAUDE_LOCAL_FILE, claudeImport, localImport } from "./claude-md.ts";
import { copy } from "./copy.ts";
import {
  GeneratedFileError,
  isClaudeCode,
  isSectionCurrent,
  readAgentsSection,
} from "./generate.ts";
import type { Io } from "./io.ts";
import { hasCode } from "./skills.ts";

export type Tools = { claudeCode: boolean; codex: boolean };

type Want = "file" | "dir";

/**
 * Whether `path` exists as `want`, following links (a tool on PATH is often a link into its
 * package). A path that cannot be read counts as absent, as detection must never stop a command.
 */
async function exists(path: string, want: Want): Promise<boolean> {
  try {
    const info = await stat(path);
    return want === "dir" ? info.isDirectory() : info.isFile();
  } catch (error) {
    if (hasCode(error, "ENOENT", "ENOTDIR", "EACCES", "EPERM", "ELOOP", "ENAMETOOLONG")) {
      return false;
    }
    throw error;
  }
}

/** The names a `codex` command has on PATH: on Windows npm installs `codex.cmd`. */
function codexNames(): string[] {
  return process.platform === "win32" ? ["codex.exe", "codex.cmd", "codex"] : ["codex"];
}

/**
 * Codex counts as detected when `codex` is on PATH, when its home folder exists
 * (`CODEX_HOME`, else `~/.codex/`) or when the project has a `.codex/` folder.
 */
async function isCodex(root: string, env: Io["env"]): Promise<boolean> {
  if (await exists(join(root, ".codex"), "dir")) return true;
  const codexHome = env.CODEX_HOME;
  if (codexHome !== undefined && codexHome !== "") {
    if (await exists(codexHome, "dir")) return true;
  } else {
    const home = env.HOME ?? env.USERPROFILE;
    if (home !== undefined && home !== "" && (await exists(join(home, ".codex"), "dir"))) {
      return true;
    }
  }
  const dirs = (env.PATH ?? env.Path ?? "").split(delimiter).filter((d) => d !== "");
  for (const dir of dirs) {
    for (const name of codexNames()) {
      if (await exists(join(dir, name), "file")) return true;
    }
  }
  return false;
}

/** The tools detected for the project at `root`, with the machine's environment `env`. */
export async function detectTools(root: string, env: Io["env"]): Promise<Tools> {
  return { claudeCode: await isClaudeCode(root), codex: await isCodex(root, env) };
}

/** One setup line per detected tool, Claude Code first; none when no tool is detected. */
export function setupLines(tools: Tools): string[] {
  const lines: string[] = [];
  if (tools.claudeCode) lines.push(copy.setup.claudeCode);
  if (tools.codex) lines.push(copy.setup.codex);
  return lines;
}

/**
 * Prints the setup lines for the project at `root` on stdout. It runs after the command did its
 * work, so a detection that fails for any reason prints no line instead of failing the command.
 */
export async function printSetup(root: string, io: Io): Promise<void> {
  let tools: Tools;
  try {
    tools = await detectTools(root, io.env);
  } catch {
    return;
  }
  for (const line of setupLines(tools)) io.out(line);
}

/** A tool `status` may name (decision 130: only tools tested with upstairs). */
export type Tool = keyof Tools;

/** Why a detected tool does not read the plan in `AGENTS.md`. */
export type Blocked =
  | { tool: "claudeCode"; why: "noImport" | "unknown"; path: string }
  | { tool: "claudeCode"; why: "localOnly" }
  | { tool: "codex"; why: "override" };

/**
 * Whether this week's plan reaches the founder's tools through `AGENTS.md`.
 * `noSection`: no `AGENTS.md`, or one without the upstairs section. `unreadable`: a folder, a
 * link or a broken section. `stale`: the section is not the one `team apply` would write now.
 * `current`: the detected tools that read it, Claude Code first, and why the others do not.
 */
export type PlanReach =
  | { kind: "noSection" | "unreadable" | "stale" }
  | { kind: "current"; readers: Tool[]; blocked: Blocked[] };

/** The file Codex reads in place of `AGENTS.md` in the same folder (Codex's AGENTS.md guide). */
export const CODEX_OVERRIDE = "AGENTS.override.md";

/**
 * Whether Codex reads `AGENTS.override.md` in `root` instead of `AGENTS.md`: a file with content,
 * links followed. Codex skips empty files, and a folder is no instruction file.
 */
async function overrides(root: string): Promise<boolean> {
  try {
    const info = await stat(join(root, CODEX_OVERRIDE));
    return info.isFile() && info.size > 0;
  } catch (error) {
    if (hasCode(error, "ENOENT", "ENOTDIR", "EACCES", "EPERM", "ELOOP", "ENAMETOOLONG")) {
      return false;
    }
    throw error;
  }
}

/**
 * Claude Code's project instructions in `root` (Claude Code's memory docs, "AGENTS.md"): a
 * CLAUDE.md that imports AGENTS.md reads it; one that does not, reads CLAUDE.md only. With no
 * CLAUDE.md in either place, a CLAUDE.local.md decides the same way; with none of the three,
 * Claude Code reads AGENTS.md by itself (from v2.1.277). A file upstairs cannot read is unknown.
 * Only the project root is looked at, as `doctor` does: a CLAUDE.md in a folder above it is not.
 */
async function claudeReach(root: string): Promise<Blocked | "reads"> {
  const state = await claudeImport(root);
  if (state.kind === "imports") return "reads";
  if (state.kind === "lacks") return { tool: "claudeCode", why: "noImport", path: state.path };
  if (state.kind === "leftAlone") return { tool: "claudeCode", why: "unknown", path: state.path };
  const local = await localImport(root);
  if (local === "imports" || local === "absent") return "reads";
  if (local === "lacks") return { tool: "claudeCode", why: "localOnly" };
  return { tool: "claudeCode", why: "unknown", path: CLAUDE_LOCAL_FILE };
}

/**
 * Which detected tools read `section`, the upstairs section `team apply` writes now, from the
 * files in `root`. Reads only. Codex reads `AGENTS.override.md` instead of `AGENTS.md` when both
 * are in one folder. Chat apps reach the plan through the remote endpoint, not through files.
 */
export async function planReach(root: string, env: Io["env"], section: string): Promise<PlanReach> {
  let onDisk: Awaited<ReturnType<typeof readAgentsSection>>;
  try {
    onDisk = await readAgentsSection(root);
  } catch (error) {
    if (error instanceof GeneratedFileError) return { kind: "unreadable" };
    throw error;
  }
  if (onDisk.kind === "absent") return { kind: "noSection" };
  if (onDisk.kind !== "file") return { kind: "unreadable" };
  if (onDisk.section === undefined) return { kind: "noSection" };
  if (!isSectionCurrent(onDisk.section, section)) return { kind: "stale" };

  const tools = await detectTools(root, env);
  const readers: Tool[] = [];
  const blocked: Blocked[] = [];
  if (tools.claudeCode) {
    const claude = await claudeReach(root);
    if (claude === "reads") readers.push("claudeCode");
    else blocked.push(claude);
  }
  if (tools.codex) {
    if (!(await overrides(root))) readers.push("codex");
    else blocked.push({ tool: "codex", why: "override" });
  }
  return { kind: "current", readers, blocked };
}

/** The lines `status` prints under the plan for `reach`. */
export function reachLines(reach: PlanReach): string[] {
  const r = copy.status.reach;
  if (reach.kind !== "current") return [r[reach.kind]];
  const names = reach.readers.map((tool) => copy.toolNames[tool]);
  const first =
    names.length > 0 ? r.readers(names) : reach.blocked.length > 0 ? r.noReader : r.noTool;
  return [
    first,
    ...reach.blocked.map((b) => {
      if (b.why === "noImport") return r.noImport(b.path);
      if (b.why === "unknown") return r.unknown(b.path);
      if (b.why === "localOnly") return r.localOnly;
      return r.override;
    }),
  ];
}
