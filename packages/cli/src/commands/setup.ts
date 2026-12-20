// The steps `upstairs init` and `upstairs init --from` share.
import { appendFile, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { FOLDER } from "@upstairs/core";
import { copy } from "../copy.ts";
import type { Io } from "../io.ts";
import { findRoot } from "../root.ts";
import { hasCode, kindOf } from "../skills.ts";

export const README = "README.md";

/** The project root and its `upstairs/` folder (which may not exist yet). */
export type Project = { root: string; folder: string };

/**
 * Finds the project for `init` and checks that it can be set up. Prints the
 * refusal and returns `1` for an `upstairs` that is a file or a symlink, one
 * that holds a `.git` (a project of its own), and one that has `company.md`.
 */
export async function setupProject(io: Io): Promise<Project | number> {
  const root = (await findRoot(io.cwd)) ?? resolve(io.cwd);
  const folder = join(root, FOLDER);
  const kind = await kindOf(folder);
  if (kind !== "absent" && kind !== "dir") {
    io.err(copy.init.notAFolder(folder));
    return 1;
  }
  if (kind === "dir") {
    if ((await kindOf(join(folder, ".git"))) !== "absent") {
      io.err(copy.init.checkout(folder));
      return 1;
    }
    if ((await kindOf(join(folder, "company.md"))) !== "absent") {
      io.err(copy.init.hasCompany);
      return 1;
    }
  }
  return { root, folder };
}

/**
 * Writes `upstairs/README.md` when nothing is at that path. `wx` refuses an
 * existing file and a symlink, so a README the founder edited stays as it is
 * and nothing is written through a link. Returns whether it wrote the file.
 */
export async function writeReadme(folder: string): Promise<boolean> {
  try {
    await writeFile(join(folder, README), `${copy.init.readme.join("\n")}\n`, { flag: "wx" });
    return true;
  } catch (error) {
    if (hasCode(error, "EEXIST")) return false;
    throw error;
  }
}

/** `.gitignore` at the project root. */
export const GITIGNORE = ".gitignore";
const SYNC_STATE_LINE = ".upstairs/";

/**
 * Makes git leave out `.upstairs/`, this machine's sync state (call 355): appends the line to
 * the project's `.gitignore`, or starts one, unless a line names the folder already. A
 * `.gitignore` that is a symlink or not a file is left alone. Returns whether it wrote.
 */
export async function ignoreSyncState(root: string): Promise<boolean> {
  const path = join(root, GITIGNORE);
  const kind = await kindOf(path);
  if (kind === "absent") {
    try {
      await writeFile(path, `${SYNC_STATE_LINE}\n`, { flag: "wx" });
      return true;
    } catch (error) {
      if (hasCode(error, "EEXIST")) return false;
      throw error;
    }
  }
  if (kind !== "file") return false;
  const text = await readFile(path, "utf8");
  const named = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .some((line) => /^\/?\.upstairs\/?$/.test(line));
  if (named) return false;
  const gap = text === "" || text.endsWith("\n") ? "" : "\n";
  await appendFile(path, `${gap}${SYNC_STATE_LINE}\n`);
  return true;
}
