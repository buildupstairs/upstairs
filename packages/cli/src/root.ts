import { stat } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { FOLDER } from "@upstairs/core";

async function kind(path: string): Promise<"dir" | "other" | undefined> {
  try {
    return (await stat(path)).isDirectory() ? "dir" : "other";
  } catch {
    return undefined;
  }
}

function ancestors(start: string): string[] {
  const list: string[] = [];
  let dir = start;
  for (;;) {
    list.push(dir);
    const parent = dirname(dir);
    if (parent === dir) return list;
    dir = parent;
  }
}

function isInside(path: string, folder: string): boolean {
  return path === folder || path.startsWith(folder.endsWith(sep) ? folder : folder + sep);
}

/**
 * Whether `dir` holds a company folder. A folder named `upstairs` that holds
 * `.git` is a checkout (a project named upstairs), not a company folder. The
 * candidate needs `company.md` when `start` lies inside it, so a project
 * folder that happens to be called upstairs does not count, and when it lies
 * above the nearest `.git` (`aboveGit`), so an empty `upstairs/` next to a new
 * repo does not pull that repo's files out of it.
 */
async function holdsCompanyFolder(dir: string, start: string, aboveGit: boolean): Promise<boolean> {
  const folder = join(dir, FOLDER);
  if ((await kind(folder)) !== "dir") return false;
  if ((await kind(join(folder, ".git"))) !== undefined) return false;
  if (aboveGit || isInside(start, folder)) {
    return (await kind(join(folder, "company.md"))) === "other";
  }
  return true;
}

/**
 * The project root: the nearest folder from `start` upward that holds an
 * `upstairs/` company folder, else the nearest that holds `.git` (a folder, or
 * a file as in a worktree or submodule), else `undefined`. Above the nearest
 * `.git`, an `upstairs/` folder counts only when it holds `company.md`.
 */
export async function findRoot(start: string): Promise<string | undefined> {
  const from = resolve(start);
  const dirs = ancestors(from);
  let git: number | undefined;
  for (const [i, dir] of dirs.entries()) {
    if ((await kind(join(dir, ".git"))) !== undefined) {
      git = i;
      break;
    }
  }
  for (const [i, dir] of dirs.entries()) {
    if (await holdsCompanyFolder(dir, from, git !== undefined && i > git)) return dir;
  }
  return git === undefined ? undefined : dirs[git];
}

/** Whether `root` is a git project or lies in one. */
export async function inGit(root: string): Promise<boolean> {
  for (const dir of ancestors(resolve(root))) {
    if ((await kind(join(dir, ".git"))) !== undefined) return true;
  }
  return false;
}
