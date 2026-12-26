#!/usr/bin/env node
// Your last week: what got built in the last 7 days, held against your three goals.
//
//   node your-last-week.mjs [folder ...]      (no folder means the current one)
//
// It reads git on this computer and prints to the screen. It opens no network connection,
// writes no file and starts no program other than git. It needs Node 20 or newer.
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { basename, delimiter, isAbsolute, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const MAX_COMMITS = 2000; // newest commits read per repository
const MAX_OFF_MAIN = 5000; // commits walked to find work outside the main branch
const MAX_BYTES = 32 * 1024 * 1024; // most output accepted from one git call
const MAX_LINES = 3; // lines shown per goal and per list
const DAYS = 7;
const MAIN_NAMES = ["main", "master", "trunk"];

// Every sentence the script prints.
const TEXT = {
  help: "Usage: node your-last-week.mjs [folder ...]\nShows what got built in the last 7 days, held against your three goals. Reads git on this computer and sends nothing.",
  oldNode: "This script needs Node 20 or newer.",
  noGit: "I could not find git. Install git, then run this again.",
  notRepo: (folder) => `${folder} is not a git repository, so I skipped it.`,
  notTrusted: (folder) =>
    `Git does not trust ${folder} because another user owns it, so I skipped it.`,
  unreadable: (name) => `I could not read the history of ${name}, so I skipped it.`,
  nothingToRead: "There is no git repository to read. Run this inside one, or name its folder.",
  intro:
    "Which three goals did you have for the last 7 days? One line each. Press enter to skip one.",
  prompt: (number) => `Goal ${number}: `,
  again: "I need at least one goal to compare your week with. Try once more.",
  stop: "No goal, so there is nothing to compare. When you know your goals, run this again.",
  quiet: "No commit in the last 7 days.",
  head: (count) =>
    `Your last week: ${changes(count)} in the last 7 days, merges left out. A squash merge can count twice.`,
  guess: 'I guess from commit messages and file names, so every match says "looks like".',
  shallow: (name) => `${name} is a shallow clone, so some of its history is missing.`,
  truncated: (name) => `${name} is large: I read only its newest ${MAX_COMMITS} commits.`,
  noFiles: (name) => `I could not read the file names in ${name}, so I used commit messages only.`,
  goal: (number, goal, count) => `Goal ${number}: ${goal} (${changes(count)})`,
  match: (subject, words) => `  looks like: ${subject} [${words}]`,
  times: (count) => ` (${count} times)`,
  more: (count) => `  and ${count} more`,
  other: (count) => `Not on your goals (${changes(count)})`,
  empty: "Nothing that looks like these goals",
  noWords: " (too general to match on)",
  branches: "Branches with work that is on no main branch (remote ones as of your last fetch)",
  branch: (name, count) => `  ${name}: ${changes(count)}`,
  moreBranches: (count) => `  and ${count} more branches`,
  noMain: (name) => `${name} has no main, master or trunk branch, so I did not check its branches.`,
  share: (goals, onGoals, other) =>
    `Last week: ${changes(onGoals)} that ${onGoals === 1 ? "looks" : "look"} like my ${goals} ${goals === 1 ? "goal" : "goals"}, ${other} on something else.`,
  private: "Nothing left your computer. This script read git here and sent nothing.",
};

function changes(count) {
  return `${count} ${count === 1 ? "change" : "changes"}`;
}

// ---- Pure functions: cleaning and matching --------------------------------------------------

/** Text from a repository or a keyboard, made safe to print: no escape codes, no control or
 *  direction characters, one line. */
export function clean(text) {
  return String(text)
    .replace(/\u001b\][^\u0007\u001b]*(\u0007|\u001b\\)?/g, "")
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/[\t\r\n]+/g, " ")
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "")
    .replace(/ {2,}/g, " ")
    .trim();
}

// Words too common in goals, commits or paths to say which goal a change belongs to.
const COMMON = new Set(
  (
    "a an and are as at be by for from get got have in into is it its my no not of on or our out " +
    "so that the their them this to up we with without your i all any more most new first last " +
    "next week day today add adds make makes build ship launch start finish fix update improve " +
    "change create set use work working do done feat chore refactor docs app src lib page file " +
    "test one two three five ten"
  ).split(" "),
);

// People and business words turn up in any history, so one of them alone says nothing.
const WEAK = new Set(
  (
    "founder customer user client people person team talk call get first set meet meeting open " +
    "web business company product sell sale"
  )
    .split(" ")
    .map(stem),
);

/** A rough English stem, applied to goals and commits alike: pricing and price both give "pric". */
function stem(word) {
  let s = word;
  if (s.length > 4 && s.endsWith("ies")) s = `${s.slice(0, -3)}y`;
  else if (s.length > 3 && s.endsWith("s") && !s.endsWith("ss")) s = s.slice(0, -1);
  const cut = s.replace(/(ing|ed|ment)$/, "");
  if (cut !== s && cut.length >= 3) s = cut.replace(/([gmnpt])\1$/, "$1");
  return s.length > 3 && s.endsWith("e") ? s.slice(0, -1) : s;
}

function split(text) {
  return text
    .replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

/** The stems a text holds, plus each neighbouring pair joined, so "sign-up" meets "signup". */
function stems(text) {
  const words = split(text);
  const pairs = words.slice(1).map((word, i) => words[i] + word);
  return new Set([...words, ...pairs].map(stem));
}

/** The words of a goal worth matching on: a Map from stem to the word as the founder typed it. */
export function goalWords(goal) {
  const words = split(goal);
  const found = new Map();
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    // "sign up" means signing up, not "sign": it meets "signup" and "sign-up" only.
    if (word === "sign" && words[i + 1] === "up") {
      found.set(stem("signup"), "sign up");
      i++;
      continue;
    }
    const counts = word.length > 1 && !/^\d+$/.test(word);
    if (counts && !COMMON.has(word) && !COMMON.has(stem(word))) found.set(stem(word), word);
  }
  return found;
}

/** How well one change fits one goal: a word in the message counts twice a word in a file name.
 *  A miss is better than a false match, so weak words need a second word in the message. */
export function matchGoal(goal, commit) {
  const inSubject = stems(commit.subject);
  const inFiles = stems(commit.files.map((f) => f.replace(/\.[^./]+$/, "")).join(" / "));
  const words = [];
  let score = 0;
  let strong = false;
  let said = 0;
  for (const [key, word] of goal) {
    const points = inSubject.has(key) ? 2 : inFiles.has(key) ? 1 : 0;
    if (!points) continue;
    words.push(word);
    score += points;
    strong ||= !WEAK.has(key);
    said += points === 2 ? 1 : 0;
  }
  return strong || said > 1 ? { score, words } : { score: 0, words: [] };
}

/** Puts each change on at most one goal, the best fit and on a tie the first. */
export function sortIntoGoals(goals, commits) {
  const onGoals = goals.map(() => []);
  const rest = [];
  for (const commit of commits) {
    let best = { score: 0 };
    goals.forEach((goal, index) => {
      const match = matchGoal(goal, commit);
      if (match.score > best.score) best = { ...match, index };
    });
    if (best.score) onGoals[best.index].push({ ...commit, words: best.words, score: best.score });
    else rest.push(commit);
  }
  return { onGoals, rest };
}

/** The line a founder may pass on. Counts only, never commit text. */
export function shareLine(goals, onGoals, other) {
  return TEXT.share(goals, onGoals, other);
}

// ---- Reading git ----------------------------------------------------------------------------

const run = promisify(execFile);

/** Windows looks for a program in the current folder first, which here is a repository. */
function gitProgram() {
  if (process.platform !== "win32") return "git";
  const folders = (process.env.Path ?? process.env.PATH ?? "").split(delimiter);
  return (
    folders
      .filter(isAbsolute)
      .map((f) => join(f, "git.exe"))
      .find(existsSync) ?? "git.exe"
  );
}

function gitEnv() {
  const env = { ...process.env };
  // These would point git at another repository than the folder named, or start a program.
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
  };
}

async function git(folder, args) {
  const safe = [
    "--no-pager",
    "--no-replace-objects",
    "-c",
    "core.fsmonitor=false",
    "-c",
    "log.showSignature=false",
  ];
  const { stdout } = await run(gitProgram(), [...safe, "-C", folder, ...args], {
    env: gitEnv(),
    maxBuffer: MAX_BYTES,
    timeout: 60_000,
    windowsHide: true,
  });
  return stdout;
}

/** Which folders are repositories. Two folders of one repository count once. */
async function findRepos(folders) {
  const repos = new Map();
  const problems = [];
  for (const folder of folders) {
    try {
      const out = await git(folder, ["rev-parse", "--git-common-dir", "--is-shallow-repository"]);
      const [common, shallow] = out.trim().split("\n");
      const key = realpathSync(resolve(folder, common));
      const name = clean(basename(resolve(folder)));
      repos.set(key, { folder, name, shallow: shallow === "true" });
    } catch (error) {
      if (error.code === "ENOENT" && error.syscall?.startsWith("spawn")) throw error;
      const untrusted = String(error.stderr).includes("dubious ownership");
      problems.push((untrusted ? TEXT.notTrusted : TEXT.notRepo)(clean(folder)));
    }
  }
  return { repos: [...repos.values()], problems };
}

const SINCE = `--since=${DAYS} days ago`;
const ALL = ["--branches", "--remotes"];

async function readRefs(folder) {
  const out = await git(folder, [
    "for-each-ref",
    "--format=%(refname)%00%(objectname)%00%(symref)",
    "refs/heads",
    "refs/remotes",
  ]);
  return out
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [ref, hash, target] = line.split("\0");
      return { ref, hash, target };
    });
}

async function readCommits(repo, withFiles) {
  const mark = randomUUID(); // separates commits: no message or file name can contain it
  const out = await git(repo.folder, [
    "log",
    SINCE,
    "--no-merges",
    `--max-count=${MAX_COMMITS + 1}`,
    "--encoding=UTF-8",
    "--no-show-signature",
    "--no-ext-diff",
    "--no-textconv",
    "--no-renames",
    ...(withFiles ? ["--name-only"] : []),
    "-z",
    `--format=%x00${mark}%x00%H%x00%P%x00%at%x00%ae%x00%s`,
    ...ALL,
    "--",
  ]);
  const tokens = out.split("\0");
  const commits = [];
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i] === mark) {
      const [hash, parents, time, email, subject] = tokens.slice(i + 1, i + 6);
      commits.push({
        hash,
        parents,
        time: Number(time),
        author: `${time}\0${email}\0${subject}`,
        subject: clean(subject).slice(0, 200),
        files: [],
      });
      i += 5;
      continue;
    }
    const file = tokens[i].replace(/^\n/, "");
    const current = commits.at(-1);
    if (file && current && current.files.length < 100) current.files.push(clean(file));
  }
  // The cut-off commit of a shallow clone lists every file as new, which would match anything.
  if (repo.shallow) for (const c of commits) if (!c.parents) c.files = [];
  return commits;
}

const shortName = (ref) => ref.replace(/^refs\/heads\/|^refs\/remotes\/[^/]+\//, "");

/** A rebased or cherry-picked copy keeps author, second, message and files. Without the file
 *  names two changes cannot be told from two copies, so then each counts. */
function copyKey(commit) {
  return commit.files.length
    ? `${commit.author}\0${[...commit.files].sort().join("\0")}`
    : commit.hash;
}

/** The changes of one repository, and for each other branch those that no main branch holds. */
async function readRepo(repo) {
  const notes = repo.shallow ? [TEXT.shallow(repo.name)] : [];
  const refs = await readRefs(repo.folder);
  if (!refs.length) return { commits: [], branches: [], notes };

  let read;
  try {
    read = await readCommits(repo, true);
  } catch {
    // Too many names, or a partial clone that does not hold them all.
    read = await readCommits(repo, false);
    notes.push(TEXT.noFiles(repo.name));
  }
  if (read.length > MAX_COMMITS) {
    notes.push(TEXT.truncated(repo.name));
    read = read.slice(0, MAX_COMMITS);
  }
  // Git's --since goes by the day a change was last rebased; the day it was written decides here.
  const from = Date.now() / 1000 - DAYS * 86_400;
  const recent = read.filter((c) => c.time >= from).map((c) => ({ ...c, id: copyKey(c) }));
  const changesById = new Map();
  for (const commit of recent) {
    const known = changesById.get(commit.id);
    if (known) known.hashes.push(commit.hash);
    else changesById.set(commit.id, { ...commit, hashes: [commit.hash] });
  }
  const commits = [...changesById.values()];

  const remoteHeads = new Set(refs.map((r) => r.target).filter(Boolean));
  const isMain = ({ ref }) => remoteHeads.has(ref) || MAIN_NAMES.includes(shortName(ref));
  const mains = refs.filter((r) => !r.target && isMain(r)).map((r) => r.ref);
  if (!mains.length) {
    if (commits.length) notes.push(TEXT.noMain(repo.name));
    return { commits, branches: [], notes };
  }

  const out = await git(repo.folder, [
    "log",
    SINCE,
    `--max-count=${MAX_OFF_MAIN}`,
    "--no-show-signature",
    "--format=%H%x00%P",
    ...ALL,
    "--not",
    ...mains,
    "--",
  ]);
  const offMain = new Map(
    out
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [hash, parents] = line.split("\0");
        return [hash, parents.split(" ")];
      }),
  );
  // A change that was rebased or cherry-picked onto main has a second copy there.
  const onMain = new Set(recent.filter((c) => !offMain.has(c.hash)).map((c) => c.id));
  const byHash = new Map(recent.map((c) => [c.hash, c]));

  const branches = new Map();
  for (const { ref, hash } of refs.filter((r) => !r.target && !isMain(r))) {
    const name = clean(shortName(ref));
    const ids = branches.get(name) ?? new Set();
    const queue = [hash];
    const seen = new Set();
    while (queue.length) {
      const next = queue.pop();
      if (seen.has(next) || !offMain.has(next)) continue;
      seen.add(next);
      const id = byHash.get(next)?.id;
      if (id && !onMain.has(id)) ids.add(id);
      queue.push(...offMain.get(next));
    }
    if (ids.size) branches.set(name, ids);
  }
  return { commits, branches: [...branches].map(([name, ids]) => ({ name, ids })), notes };
}

/** Reads every repository. A commit seen in two of them, told by its hash, counts once. */
async function readWeek(repos) {
  const commits = [];
  const counted = new Set();
  const branches = new Map();
  let failed = false;
  const notes = [];
  for (const repo of repos) {
    try {
      const read = await readRepo(repo);
      notes.push(...read.notes);
      for (const commit of read.commits) {
        if (!commit.hashes.some((hash) => counted.has(hash))) commits.push(commit);
        commit.hashes.forEach((hash) => counted.add(hash));
      }
      for (const { name, ids } of read.branches) {
        const label = repos.length > 1 ? `${repo.name} ${name}` : name;
        branches.set(`${name}\0${[...ids].sort().join("\0")}`, { name: label, count: ids.size });
      }
    } catch {
      notes.push(TEXT.unreadable(repo.name));
      failed = true;
    }
  }
  return {
    commits,
    failed,
    branches: [...branches.values()].sort((a, b) => b.count - a.count),
    notes,
  };
}

// ---- Output ---------------------------------------------------------------------------------

const short = (text) => (text.length > 72 ? `${text.slice(0, 69)}...` : text);

/** At most five lines; equal messages share one, and the rest is a count. */
function listing(commits, line) {
  const groups = new Map();
  for (const commit of commits) {
    groups.set(commit.subject, [...(groups.get(commit.subject) ?? []), commit]);
  }
  const shown = [...groups.values()].slice(0, MAX_LINES);
  const lines = shown.map((g) => line(g[0]) + (g.length > 1 ? TEXT.times(g.length) : ""));
  const left = commits.length - shown.reduce((sum, g) => sum + g.length, 0);
  return left ? [...lines, TEXT.more(left)] : lines;
}

function report(goals, { commits, branches, notes, failed }) {
  // A week that could not be read is not a quiet week.
  if (!commits.length) return ["", ...notes, ...(failed ? [] : [TEXT.quiet]), TEXT.private];
  const { onGoals, rest } = sortIntoGoals(
    goals.map((g) => g.words),
    commits,
  );
  const out = ["", TEXT.head(commits.length), TEXT.guess, ...notes];
  const empty = [];
  goals.forEach((goal, i) => {
    const found = onGoals[i].sort((a, b) => b.score - a.score);
    const title = TEXT.goal(i + 1, goal.text, found.length);
    if (!found.length) {
      const general = [...goal.words.keys()].every((key) => WEAK.has(key));
      empty.push(`  Goal ${i + 1}: ${goal.text}${general ? TEXT.noWords : ""}`);
    } else {
      out.push("", title);
      out.push(...listing(found, (c) => TEXT.match(short(c.subject), c.words.join(", "))));
    }
  });
  if (rest.length)
    out.push("", TEXT.other(rest.length), ...listing(rest, (c) => `  ${short(c.subject)}`));
  if (empty.length) out.push("", TEXT.empty, ...empty);
  if (branches.length) {
    out.push("", TEXT.branches);
    out.push(...branches.slice(0, MAX_LINES).map((b) => TEXT.branch(b.name, b.count)));
    if (branches.length > MAX_LINES) out.push(TEXT.moreBranches(branches.length - MAX_LINES));
  }
  const matched = commits.length - rest.length;
  return [...out, "", shareLine(goals.length, matched, rest.length), TEXT.private];
}

// ---- The conversation -----------------------------------------------------------------------

/** Up to three goals, asked before anything from git is shown. Two rounds, then none. */
async function askGoals(say) {
  const terminal = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const input = createInterface({ input: process.stdin, output: process.stdout, terminal });
  input.on("SIGINT", () => process.exit(130));
  const lines = input[Symbol.asyncIterator]();
  const goals = [];
  say(TEXT.intro);
  let ended = false;
  for (let round = 0; round < 2 && !goals.length && !ended; round++) {
    if (round) say(TEXT.again);
    for (let number = 1; number <= 3 && !ended; number++) {
      // In a terminal readline must own the prompt, or editing the line would erase it.
      if (terminal) {
        input.setPrompt(TEXT.prompt(number));
        input.prompt();
      } else process.stdout.write(TEXT.prompt(number));
      const { value, done } = await lines.next();
      if (!terminal || done) process.stdout.write("\n");
      ended = Boolean(done);
      const text = done ? "" : clean(value).slice(0, 200);
      if (text) goals.push({ text, words: goalWords(text) });
    }
  }
  input.close();
  return goals;
}

async function main(args) {
  const say = (line) => process.stdout.write(`${line}\n`);
  if (args.includes("--help") || args.includes("-h")) return say(TEXT.help);
  if (Number(process.versions.node.split(".")[0]) < 20) {
    process.exitCode = 1;
    return say(TEXT.oldNode);
  }
  let found;
  try {
    found = await findRepos(args.length ? args : ["."]);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    process.exitCode = 1;
    return say(TEXT.noGit);
  }
  found.problems.forEach(say);
  if (!found.repos.length) {
    process.exitCode = 1;
    return say(TEXT.nothingToRead);
  }
  const goals = await askGoals(say);
  if (!goals.length) return say(TEXT.stop);
  report(goals, await readWeek(found.repos)).forEach(say);
}

// Run only when started directly, so the tests can import the pure functions above.
const startedDirectly =
  process.argv[1] &&
  existsSync(process.argv[1]) &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
if (startedDirectly) await main(process.argv.slice(2));
