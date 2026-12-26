import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { delimiter, isAbsolute, join, relative, sep } from "node:path";
import { promisify } from "node:util";
import { FOLDER } from "@upstairs/core";
import { z } from "zod";
import { hasCode } from "./skills.ts";
import { cleanLine } from "./text.ts";
import type { Change } from "./week-match.ts";

// Reads one repository for `npx upstairs week`, and only reads: git gets argument lists and no
// shell, no pager, no network, and starts no program a repository's config names.

/** The newest commits read, and those walked to find work outside the main branch. */
export const MAX_COMMITS = 2000;
const MAX_OFF_MAIN = 5000;
/** The most output taken from one git call, and the most file names kept of one commit. */
const MAX_BYTES = 32 * 1024 * 1024;
const MAX_FILES = 100;
const MAX_SUBJECT = 200;
const TIMEOUT_MS = 60_000;
const MAIN_NAMES = ["main", "master", "trunk"];

export type GitNote = "shallow" | "truncated" | "noFiles" | "noMain";
export type GitProblem = "noGit" | "notRepo" | "notTrusted" | "unreadable";
/** `name` is undefined for commits on a detached HEAD, which no branch holds. */
export type Branch = { name: string | undefined; ids: string[] };
export type GitWeek = {
  changes: Change[];
  /** Each branch with work no main branch holds, by the ids of its changes. */
  branches: Branch[];
  notes: GitNote[];
};

const run = promisify(execFile);
type Git = (args: string[]) => Promise<string>;
type Env = Record<string, string | undefined>;

/** Windows looks for a program in the current folder first, which here is a repository. */
function gitProgram(env: Env): string {
  if (process.platform !== "win32") return "git";
  const found = (env.Path ?? env.PATH ?? "")
    .split(delimiter)
    .filter(isAbsolute)
    .map((folder) => join(folder, "git.exe"))
    .find((path) => existsSync(path));
  return found ?? "git.exe";
}

function gitEnv(from: Env): Env {
  const env = { ...from };
  // These would point git at another repository than this folder's, or start a program.
  for (const name of [
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_COMMON_DIR",
    "GIT_INDEX_FILE",
    "GIT_OBJECT_DIRECTORY",
    "GIT_NAMESPACE",
    "GIT_EXTERNAL_DIFF",
  ]) {
    delete env[name];
  }
  return {
    ...env,
    // A partial clone would otherwise fetch missing objects: no transport is allowed at all.
    GIT_ALLOW_PROTOCOL: "none",
    GIT_NO_LAZY_FETCH: "1",
    GIT_OPTIONAL_LOCKS: "0",
    GIT_TERMINAL_PROMPT: "0",
    // The one reading of git's messages, "dubious ownership", needs them in English.
    LC_ALL: "C",
  };
}

const SETTINGS = [
  "core.fsmonitor=false",
  "log.showSignature=false",
  // File names from the top of the repository, and those of its first commit too.
  "diff.relative=false",
  "log.showRoot=true",
];

function gitIn(folder: string, env: Env): Git {
  const safe = ["--no-pager", "--no-replace-objects", ...SETTINGS.flatMap((s) => ["-c", s])];
  const [program, childEnv] = [gitProgram(env), gitEnv(env)];
  return async (args) => {
    const { stdout } = await run(program, [...safe, "-C", folder, ...args], {
      env: childEnv as NodeJS.ProcessEnv,
      maxBuffer: MAX_BYTES,
      timeout: TIMEOUT_MS,
      windowsHide: true,
    });
    return stdout;
  };
}

const ALL = ["--branches", "--remotes"];
const HEAD = "HEAD";
const since = (from: Date): string => `--since=@${Math.floor(from.getTime() / 1000)} +0000`;

type Ref = { ref: string; hash: string; target: string };

async function readRefs(git: Git): Promise<Ref[]> {
  const format = "--format=%(refname)%00%(objectname)%00%(symref)";
  const out = await git(["for-each-ref", format, "refs/heads", "refs/remotes"]);
  return out
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [ref = "", hash = "", target = ""] = line.split("\0");
      return { ref, hash, target };
    });
}

const Head = z.tuple([
  z.string().regex(/^[0-9a-f]{40,64}$/),
  z.string(), // parents
  z.coerce.number().int(),
  z.string(), // email
  z.string(), // subject
]);

type Commit = Omit<Change, "own"> & { hash: string; manyFiles: boolean };

/** A rebased or cherry-picked copy keeps author, second, message and files. Without the file
 *  names two changes cannot be told from two copies, so then each counts. */
const copyId = (hash: string, author: string, files: string[]): string =>
  files.length > 0 ? [author, ...[...files].sort()].join("\0") : hash;

async function readCommits(
  git: Git,
  starts: string[],
  from: Date,
  shallow: boolean,
  withFiles: boolean,
): Promise<Commit[]> {
  const mark = randomUUID(); // begins each commit: no message or file name can contain it
  const out = await git([
    "log",
    since(from),
    "--no-merges",
    `--max-count=${MAX_COMMITS + 1}`,
    "--encoding=UTF-8",
    "--no-color",
    "--no-show-signature",
    "--no-ext-diff",
    "--no-textconv",
    "--no-renames",
    ...(withFiles ? ["--name-only"] : []),
    "-z",
    `--format=%x00${mark}%x00%H%x00%P%x00%at%x00%ae%x00%s`,
    ...starts,
    "--",
  ]);
  const commits: Commit[] = [];
  const tokens = out.split("\0");
  let i = tokens.indexOf(mark);
  while (i >= 0) {
    const next = tokens.indexOf(mark, i + 1);
    const end = next < 0 ? tokens.length : next;
    const [hash, parents, time, email, subject] = Head.parse(tokens.slice(i + 1, i + 6));
    const names = tokens
      .slice(i + 6, end)
      .map((name) => name.replace(/^\n/, ""))
      .filter(Boolean);
    // The cut-off commit of a shallow clone lists every file as new, which would match anything.
    const files = shallow && parents === "" ? [] : names.slice(0, MAX_FILES);
    commits.push({
      hash,
      id: copyId(hash, [time, email, subject].join("\0"), files),
      subject: Array.from(cleanLine(subject.slice(0, 10 * MAX_SUBJECT)))
        .slice(0, MAX_SUBJECT)
        .join(""),
      files,
      time,
      manyFiles: names.length > MAX_FILES,
    });
    i = next;
  }
  return commits;
}

const shortName = (ref: string): string => ref.replace(/^refs\/(heads|remotes\/[^/]+)\//, "");

/** The commits no main branch holds, each with its parents. */
async function readOffMain(
  git: Git,
  starts: string[],
  from: Date,
  mains: string[],
): Promise<Map<string, string[]>> {
  const out = await git([
    "log",
    since(from),
    `--max-count=${MAX_OFF_MAIN}`,
    "--no-color",
    "--no-show-signature",
    "--format=%H%x00%P",
    ...starts,
    "--not",
    ...mains,
    "--",
  ]);
  return new Map(
    out
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [hash = "", parents = ""] = line.split("\0");
        return [hash, parents.split(" ").filter(Boolean)];
      }),
  );
}

/** For each other branch, the changes that no main branch holds; local and remote count as one. */
function offMainByBranch(
  refs: Ref[],
  commits: Commit[],
  offMain: Map<string, string[]>,
): GitWeek["branches"] {
  // A change that was rebased or cherry-picked onto main has a second copy there.
  const onMain = new Set(commits.filter((c) => !offMain.has(c.hash)).map((c) => c.id));
  const byHash = new Map(commits.map((c) => [c.hash, c.id]));
  const branches = new Map<string, Set<string>>();
  for (const { ref, hash } of refs) {
    const name = shortName(ref);
    const ids = branches.get(name) ?? new Set<string>();
    const queue = [hash];
    const seen = new Set<string>();
    for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
      const parents = offMain.get(next);
      if (parents === undefined || seen.has(next)) continue;
      seen.add(next);
      const id = byHash.get(next);
      if (id !== undefined && !onMain.has(id)) ids.add(id);
      queue.push(...parents);
    }
    branches.set(name, ids);
  }
  // A detached HEAD often stands on a branch; only what no branch holds is its own.
  const detached = [...(branches.get(HEAD) ?? [])];
  branches.delete(HEAD);
  const held = new Set([...branches.values()].flatMap((ids) => [...ids]));
  return [
    ...[...branches].map(([name, ids]) => ({ name, ids: [...ids] })),
    { name: undefined, ids: detached.filter((id) => !held.has(id)) },
  ].filter((b) => b.ids.length > 0);
}

/** The commit a detached HEAD stands on, as a ref of its own; undefined when a branch is out. */
async function detachedHead(git: Git): Promise<Ref | undefined> {
  try {
    const args = ["rev-parse", "--verify", "--quiet"];
    // In a repository without a commit HEAD names a branch that is not there yet.
    const hash = (await git([...args, `${HEAD}^{commit}`])).trim();
    const name = (await git(["rev-parse", "--symbolic-full-name", HEAD])).trim();
    return name === HEAD ? { ref: HEAD, hash, target: "" } : undefined;
  } catch {
    return undefined;
  }
}

/** The company folder's path from the top of the repository, "" when it is the top. */
async function ownPaths(git: Git, root: string): Promise<(file: string) => boolean> {
  const top = (await git(["rev-parse", "--show-toplevel"])).replace(/\r?\n$/, "");
  const inside = relative(await realpath(top), await realpath(root))
    .split(sep)
    .join("/");
  const prefix = inside === "" ? "" : `${inside}/`;
  return (file) => file.startsWith(`${prefix}${FOLDER}/`) || file === `${prefix}AGENTS.md`;
}

async function readWeek(git: Git, root: string, from: Date, to: Date): Promise<GitWeek> {
  const notes: GitNote[] = [];
  const shallow = (await git(["rev-parse", "--is-shallow-repository"])).trim() === "true";
  if (shallow) notes.push("shallow");
  const head = await detachedHead(git);
  const refs = [...(await readRefs(git)), ...(head === undefined ? [] : [head])];
  const starts = head === undefined ? ALL : [...ALL, HEAD];
  if (refs.length === 0) return { changes: [], branches: [], notes };

  let read: Commit[];
  try {
    read = await readCommits(git, starts, from, shallow, true);
  } catch {
    // Too many names, or a partial clone that does not hold them all.
    read = await readCommits(git, starts, from, shallow, false);
    notes.push("noFiles");
  }
  if (read.length > MAX_COMMITS) {
    notes.push("truncated");
    read = read.slice(0, MAX_COMMITS);
  }
  // Git's --since goes by the day a change was last rebased; the day it was written decides here.
  const [start, end] = [from.getTime() / 1000, to.getTime() / 1000];
  const commits = read.filter((c) => c.time >= start && c.time < end);
  const isOwn = await ownPaths(git, root);
  const changes = new Map<string, Change>();
  for (const { id, subject, files, time, manyFiles } of commits) {
    const own = files.length > 0 && !manyFiles && files.every(isOwn);
    if (!changes.has(id)) changes.set(id, { id, subject, files, time, own });
  }

  // The branch a remote's HEAD names counts as main, and so does its local copy.
  const mainNames = new Set([
    ...MAIN_NAMES,
    ...refs.flatMap((r) => (r.target ? [shortName(r.target)] : [])),
  ]);
  const real = refs.filter((r) => r.target === "");
  const mains = real.filter((r) => mainNames.has(shortName(r.ref)));
  if (mains.length === 0) {
    if (changes.size > 0) notes.push("noMain");
    return { changes: [...changes.values()], branches: [], notes };
  }
  const offMain = await readOffMain(
    git,
    starts,
    from,
    mains.map((r) => r.ref),
  );
  const others = real.filter((r) => !mains.includes(r));
  return {
    changes: [...changes.values()],
    branches: offMainByBranch(others, commits, offMain),
    notes,
  };
}

const says = (error: unknown, words: string): boolean =>
  error instanceof Error && "stderr" in error && String(error.stderr).includes(words);

/** A repository that git can read, or why there is none. */
export type Repository = { git: Git; root: string };

/** The repository `cwd` is in. `root` is the folder that holds upstairs/. */
export async function openGit(where: {
  cwd: string;
  root: string;
  env: Env;
}): Promise<Repository | GitProblem> {
  const git = gitIn(where.cwd, where.env);
  try {
    // A bare repository has no files, so no plan of its own either.
    const inside = (await git(["rev-parse", "--is-inside-work-tree"])).trim() === "true";
    return inside ? { git, root: where.root } : "notRepo";
  } catch (error) {
    if (hasCode(error, "ENOENT")) return "noGit";
    if (says(error, "dubious ownership")) return "notTrusted";
    return says(error, "not a git repository") ? "notRepo" : "unreadable";
  }
}

/**
 * The changes written from `from` up to `to` on all branches and a detached HEAD, each once,
 * merges left out. A week that could not be read is not a quiet week.
 */
export async function readGit(
  { git, root }: Repository,
  from: Date,
  to: Date,
): Promise<GitWeek | GitProblem> {
  try {
    return await readWeek(git, root, from, to);
  } catch {
    return "unreadable";
  }
}
