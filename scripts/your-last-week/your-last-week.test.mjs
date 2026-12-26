// Run: node --test scripts/your-last-week/your-last-week.test.mjs (pnpm test:scripts)
// Builds throwaway repositories in a temp folder. No network, no package.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { clean, goalWords, matchGoal, shareLine, sortIntoGoals } from "./your-last-week.mjs";

const script = join(dirname(fileURLToPath(import.meta.url)), "your-last-week.mjs");
const root = mkdtempSync(join(tmpdir(), "ylw-"));
after(() => rmSync(root, { recursive: true, force: true }));

const emptyConfig = join(root, "gitconfig");
writeFileSync(emptyConfig, "");
const env = {
  ...process.env,
  GIT_CONFIG_GLOBAL: emptyConfig,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "A",
  GIT_AUTHOR_EMAIL: "a@example.com",
  GIT_COMMITTER_NAME: "A",
  GIT_COMMITTER_EMAIL: "a@example.com",
};

function git(dir, args, extra = {}) {
  return execFileSync("git", ["-C", dir, ...args], {
    env: { ...env, ...extra },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

for (const name of ["GIT_SSH", "GIT_SSH_COMMAND", "GIT_EXTERNAL_DIFF", "GIT_PAGER", "PAGER"]) {
  delete env[name];
}

let counter = 0;
function newRepo() {
  const dir = join(root, `repo${++counter}`);
  mkdirSync(dir);
  git(dir, ["init", "-q", "-b", "main"]);
  return dir;
}

const ago = (days) => new Date(Date.now() - days * 86_400_000 + counter * 1000).toISOString();

function commit(dir, message, { file, daysAgo = 1, at, authoredDaysAgo } = {}) {
  const name = file ?? `f${++counter}.txt`;
  mkdirSync(dirname(join(dir, name)), { recursive: true });
  writeFileSync(join(dir, name), `${++counter}`);
  git(dir, ["add", "-A"]);
  const date = at ?? ago(daysAgo);
  git(dir, ["commit", "-q", "-m", message], {
    GIT_AUTHOR_DATE: authoredDaysAgo ? ago(authoredDaysAgo) : date,
    GIT_COMMITTER_DATE: date,
  });
}

function run(args, input, extra = {}) {
  const result = spawnSync(process.execPath, [script, ...args], {
    input,
    env: { ...env, ...extra },
    cwd: extra.cwd ?? root,
    encoding: "utf8",
  });
  return { ...result, all: result.stdout + result.stderr };
}

const goals = "Ship the pricing page\nFix onboarding emails\nTalk to customers\n";

function snapshot(dir) {
  const out = [];
  const walk = (at) => {
    for (const name of readdirSync(at).sort()) {
      const path = join(at, name);
      const stat = lstatSync(path);
      if (stat.isDirectory()) walk(path);
      else
        out.push(
          `${path} ${stat.mtimeMs} ${createHash("sha256").update(readFileSync(path)).digest("hex")}`,
        );
    }
  };
  walk(dir);
  return out;
}

describe("matching", () => {
  it("matches word forms and split words, and says which goal word matched", () => {
    const goal = goalWords("Ship the pricing page");
    assert.deepEqual(matchGoal(goal, { subject: "feat: new price table", files: [] }).words, [
      "pricing",
    ]);
    const signup = goalWords("More signups");
    assert.ok(matchGoal(signup, { subject: "fix sign-up form", files: [] }).score > 0);
  });

  it("matches camel case file names and ignores generic words", () => {
    const goal = goalWords("Improve onboarding");
    assert.ok(matchGoal(goal, { subject: "tweak", files: ["src/OnboardingFlow.tsx"] }).score > 0);
    const page = goalWords("Add the new page");
    assert.equal(matchGoal(page, { subject: "add new page", files: ["app/page.tsx"] }).score, 0);
  });

  it("puts each change on one goal, the subject before a file name", () => {
    const list = [goalWords("pricing"), goalWords("emails")];
    const commits = [{ subject: "send emails", files: ["pricing.ts"] }];
    const { onGoals, rest } = sortIntoGoals(list, commits);
    assert.equal(onGoals[0].length, 0);
    assert.equal(onGoals[1].length, 1);
    assert.equal(rest.length, 0);
  });

  it("does not match on a general people or business word alone", () => {
    const talk = goalWords("Talk to 5 customers");
    for (const subject of ["export the customer list", "founder call notes", "talk page"]) {
      assert.equal(matchGoal(talk, { subject, files: ["users/customers.ts"] }).score, 0, subject);
    }
    const setUp = goalWords("Get the first 10 founders set up");
    const commit = { subject: "docs: the founder's decisions", files: ["founders.md"] };
    assert.equal(matchGoal(setUp, commit).score, 0);
    // Two words of the goal together are enough.
    assert.ok(matchGoal(talk, { subject: "notes from customer talks", files: [] }).score > 0);
  });

  it("does not take a commit scope or a sign-in for the goal", () => {
    const shop = goalWords("Open the web shop");
    assert.equal(matchGoal(shop, { subject: "feat(web): logger", files: [] }).score, 0);
    assert.ok(matchGoal(shop, { subject: "feat(web): the shop", files: [] }).score > 0);
    const signUp = goalWords("Let people sign up");
    assert.equal(matchGoal(signUp, { subject: "fix sign-in", files: [] }).score, 0);
  });

  it("builds the line to share from counts only", () => {
    assert.equal(
      shareLine(3, 14, 9),
      "Last week: 14 changes that look like my 3 goals, 9 on something else.",
    );
    assert.equal(
      shareLine(1, 1, 0),
      "Last week: 1 change that looks like my 1 goal, 0 on something else.",
    );
  });

  it("strips escape codes and control characters", () => {
    assert.equal(clean("a\u001b[31mred\u001b[0m\u001b]0;title\u0007b\u202ec\r\nd"), "aredbc d");
  });
});

describe("the script", () => {
  it("asks for the goals before it shows a commit, then sorts the week", () => {
    const dir = newRepo();
    commit(dir, "old work on pricing", { daysAgo: 30 });
    commit(dir, "feat: pricing table");
    for (let i = 0; i < 8; i++) commit(dir, `pricing tweak ${i}`);
    commit(dir, "refactor the logger");
    const { status, stdout } = run([dir], goals);
    assert.equal(status, 0);
    assert.ok(stdout.indexOf("Goal 3") < stdout.indexOf("pricing tweak 7"));
    assert.match(stdout, /10 changes/);
    assert.equal(stdout.match(/looks like:/g).length, 3);
    assert.match(stdout, /and 6 more/);
    assert.match(stdout, /merges left out\. A squash merge can count twice\./);
    assert.match(stdout, /Not on your goals[^\n]*\n {2}refactor the logger/);
    assert.match(stdout, /Nothing that looks like[\s\S]*Fix onboarding emails/);
    assert.match(stdout, /Last week: 9 changes that look like my 3 goals, 1 on something else\./);
    assert.match(stdout, /Nothing left your computer/);
    assert.doesNotMatch(stdout, /old work/);
  });

  it("reads all branches, each change once, without merges, and names branches off main", () => {
    const dir = newRepo();
    commit(dir, "start", { daysAgo: 20 });
    git(dir, ["switch", "-q", "-c", "feat/emails"]);
    commit(dir, "welcome emails");
    git(dir, ["switch", "-q", "-c", "feat/merged", "main"]);
    commit(dir, "merged thing");
    git(dir, ["switch", "-q", "main"]);
    git(dir, ["merge", "-q", "--no-ff", "-m", "Merge the thing", "feat/merged"]);
    const clone = join(root, `clone${++counter}`);
    execFileSync("git", ["clone", "-q", dir, clone], { env, stdio: "ignore" });
    const { stdout } = run([clone, dir, join(dir)], goals);
    assert.match(stdout, /2 changes/);
    assert.doesNotMatch(stdout, /Merge the thing/);
    assert.match(stdout, /feat\/emails: 1 change\b/);
    assert.doesNotMatch(stdout, /feat\/merged:/);
  });

  it("counts a change that was rebased onto main once", () => {
    const dir = newRepo();
    commit(dir, "start", { daysAgo: 20 });
    git(dir, ["switch", "-q", "-c", "feat/x"]);
    commit(dir, "picked change");
    git(dir, ["switch", "-q", "main"]);
    commit(dir, "other");
    git(dir, ["cherry-pick", "feat/x"]);
    const { stdout } = run([dir], goals);
    assert.match(stdout, /2 changes/);
    assert.doesNotMatch(stdout, /feat\/x:/);
  });

  it("counts two changes with the same author, second and message as two", () => {
    const at = ago(1);
    const one = newRepo();
    commit(one, "wip", { at, file: "a.txt" });
    commit(one, "wip", { at, file: "b.txt" });
    assert.match(run([one], goals).stdout, /: 2 changes in the last/);
    const two = newRepo();
    commit(two, "wip", { at, file: "a.txt" });
    assert.match(run([one, two], goals).stdout, /: 3 changes in the last/);
  });

  it("counts rebased copies on several branches once, also across two clones", () => {
    const dir = newRepo();
    commit(dir, "start", { daysAgo: 20 });
    git(dir, ["switch", "-q", "-c", "a"]);
    commit(dir, "copied change");
    git(dir, ["switch", "-q", "-c", "b", "main"]);
    commit(dir, "on b only");
    git(dir, ["cherry-pick", "a"]);
    const clone = join(root, `clone${++counter}`);
    execFileSync("git", ["clone", "-q", dir, clone], { env, stdio: "ignore" });
    assert.match(run([dir, clone], goals).stdout, /: 2 changes in the last/);
  });

  it("leaves out old work that was only rebased this week", () => {
    const dir = newRepo();
    commit(dir, "written long ago", { authoredDaysAgo: 20 });
    commit(dir, "written now");
    const { stdout } = run([dir], goals);
    assert.match(stdout, /: 1 change in the last/);
    assert.doesNotMatch(stdout, /written long ago/);
  });

  it("does not call a week empty when it could not read the history", () => {
    const dir = newRepo();
    commit(dir, "first");
    const first = git(dir, ["rev-parse", "HEAD"]).trim();
    commit(dir, "second");
    rmSync(join(dir, ".git", "objects", first.slice(0, 2), first.slice(2)), { force: true });
    const { stdout } = run([dir], goals);
    assert.match(stdout, /could not read the history/);
    assert.doesNotMatch(stdout, /No commit/);
  });

  it("fits about a screen for a repository with work everywhere", () => {
    const dir = newRepo();
    commit(dir, "start", { daysAgo: 20 });
    for (const topic of ["pricing", "onboarding", "customer talks", "logger"]) {
      for (let i = 0; i < 6; i++) commit(dir, `${topic} step ${i}`);
    }
    for (let i = 0; i < 6; i++) {
      git(dir, ["switch", "-q", "-c", `feat/${i}`, "main"]);
      commit(dir, `side ${i}`);
    }
    const { stdout } = run([dir], goals);
    // From the headline on: the questions above it are the conversation, not the report.
    const lines = stdout.slice(stdout.indexOf("Your last week")).trimEnd().split("\n");
    assert.ok(lines.length <= 36, `${lines.length} lines`);
    assert.match(lines.join("\n"), /and 3 more branches/);
  });

  it("uses the current folder by default", () => {
    const dir = newRepo();
    commit(dir, "pricing");
    assert.match(run([], goals, { cwd: dir }).stdout, /1 change/);
  });

  it("asks once more when no goal is given, then stops without showing commits", () => {
    const dir = newRepo();
    commit(dir, "secret subject");
    const { status, stdout } = run([dir], "\n\n\n\n\n\n");
    assert.equal(status, 0);
    assert.match(stdout, /at least one goal/);
    assert.match(stdout, /run this again/);
    assert.doesNotMatch(stdout, /secret subject/);
    assert.match(run([dir], "").stdout, /run this again/);
    assert.match(run([dir], "\n\n\n\npricing\n\n").stdout, /secret subject/);
  });

  it("accepts one goal and skips empty lines", () => {
    const dir = newRepo();
    commit(dir, "pricing");
    assert.match(run([dir], "\npricing\n").stdout, /like my 1 goal,/);
  });

  it("says so for a folder without git, an empty repository and a quiet week", () => {
    const plain = join(root, "plain");
    mkdirSync(plain);
    const none = run([plain, join(root, "missing")], goals, { GIT_CEILING_DIRECTORIES: root });
    assert.equal(none.status, 1);
    assert.match(none.all, /not a git repository/);
    assert.match(run([newRepo()], goals).stdout, /No commit in the last 7 days/);
    const quiet = newRepo();
    commit(quiet, "long ago", { daysAgo: 40 });
    assert.match(run([quiet], goals).stdout, /No commit in the last 7 days/);
  });

  it("says so when git is missing", () => {
    const { status, all } = run([newRepo()], goals, { PATH: join(root, "nothing"), Path: "" });
    assert.equal(status, 1);
    assert.match(all, /could not find git/);
  });

  it("keeps escape codes from commits and goals off the screen", () => {
    const dir = newRepo();
    commit(dir, "pricing \u001b[2J\u001b]0;pwn\u0007 done");
    const { stdout } = run([dir], "pricing\u001b[31m\n");
    assert.match(stdout, /pricing done/);
    // eslint-disable-next-line no-control-regex
    assert.doesNotMatch(stdout, /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/);
  });

  it("says when a clone is shallow and ignores the file list of its cut-off commit", () => {
    const dir = newRepo();
    commit(dir, "start", { file: "pricing.txt", daysAgo: 2 });
    commit(dir, "unrelated");
    const clone = join(root, `clone${++counter}`);
    execFileSync("git", ["clone", "-q", "--depth", "1", pathToFileURL(dir).href, clone], {
      env,
      stdio: "ignore",
    });
    const { stdout } = run([clone], goals);
    assert.match(stdout, /shallow/);
    assert.match(stdout, /like my 3 goals, 1 on something else/);
    assert.match(stdout, /Last week: 0 changes/);
  });

  it("bounds what it reads in a very large repository", () => {
    const dir = newRepo();
    const when = Math.floor(Date.now() / 1000) - 3600;
    let stream = "";
    for (let i = 0; i < 2100; i++) {
      const message = `change ${i}`;
      stream += `commit refs/heads/main\ncommitter A <a@example.com> ${when + i} +0000\ndata ${message.length}\n${message}\n`;
    }
    execFileSync("git", ["-C", dir, "fast-import", "--quiet"], { env, input: stream });
    const { stdout } = run([dir], goals);
    assert.match(stdout, /newest 2000/);
    assert.match(stdout, /2000 changes/);
  });

  it("writes nothing to the repository", () => {
    const dir = newRepo();
    commit(dir, "pricing");
    writeFileSync(join(dir, "dirty.txt"), "not committed");
    const before = snapshot(dir);
    run([dir], goals);
    assert.deepEqual(snapshot(dir), before);
  });

  it("imports nothing that can reach a network or write a file", () => {
    const source = readFileSync(script, "utf8");
    const imports = [...source.matchAll(/(?:from|import\()\s*"([^"]+)"/g)].map((m) => m[1]).sort();
    assert.deepEqual(imports, [
      "node:child_process",
      "node:crypto",
      "node:fs",
      "node:path",
      "node:readline",
      "node:url",
      "node:util",
    ]);
    assert.doesNotMatch(source, /\bfetch\s*\(|WebSocket|XMLHttpRequest|\brequire\s*\(/);
    assert.doesNotMatch(source, /writeFile|appendFile|createWriteStream|mkdir|rmSync|unlink/);
    assert.match(source, /import \{ existsSync, realpathSync \} from "node:fs"/);
    assert.match(source, /import \{ execFile \} from "node:child_process"/);
  });
});

// Each trap is a program a repository's config names. The control first shows that an ordinary git
// call starts it here; without that, "the script did not start it" would prove nothing. CI sets
// YLW_TRAPS_MUST_FIRE, so a control that stays quiet fails there instead of being skipped.
describe("programs a repository configures", { skip: process.platform === "win32" }, () => {
  const mustFire = Boolean(process.env.YLW_TRAPS_MUST_FIRE);

  function setTrap() {
    const marker = join(root, `marker${++counter}`);
    const trap = join(root, `trap${counter}.sh`);
    writeFileSync(trap, `#!/bin/sh\ntouch '${marker}'\nexit 1\n`);
    chmodSync(trap, 0o755);
    return { trap, marker };
  }

  /** An ordinary git call, which may fail: only whether the trap ran matters. */
  function ordinary(dir, args, extra = {}) {
    spawnSync("git", ["-C", dir, ...args], { env: { ...env, ...extra }, input: "" });
  }

  function twoCommits() {
    const dir = newRepo();
    commit(dir, "first", { file: "a.txt" });
    commit(dir, "pricing", { file: "a.txt" });
    return dir;
  }

  function check(t, { dir, marker, control, extra = {} }) {
    control();
    const fired = existsSync(marker);
    rmSync(marker, { force: true });
    const { stdout } = run([dir], goals, extra);
    assert.equal(existsSync(marker), false, "the script started the program");
    assert.match(stdout, /pricing/, "the script did not read the repository");
    if (mustFire) assert.ok(fired, "the control did not start the program");
    else if (!fired) t.skip("the control did not start it: this git, or a wrapper, never does");
  }

  const cases = {
    "diff textconv": (dir, trap) => {
      writeFileSync(join(dir, ".git", "info", "attributes"), "* diff=trap\n");
      git(dir, ["config", "diff.trap.textconv", trap]);
      return { args: ["log", "-p"] };
    },
    "diff.external": (dir, trap) => {
      git(dir, ["config", "diff.external", trap]);
      return { args: ["diff", "HEAD~1", "HEAD"] };
    },
    GIT_EXTERNAL_DIFF: (dir, trap) => ({
      args: ["diff", "HEAD~1", "HEAD"],
      extra: { GIT_EXTERNAL_DIFF: trap },
    }),
    "core.fsmonitor": (dir, trap) => {
      git(dir, ["config", "core.fsmonitor", trap]);
      // The first status only notes the monitor in the index; the next one asks it.
      return { args: ["status"], times: 2 };
    },
    "an alias": (dir, trap) => {
      git(dir, ["config", "alias.trap", `!${trap}`]);
      return { args: ["trap"] };
    },
    "core.sshCommand": (dir, trap) => {
      git(dir, ["config", "core.sshCommand", trap]);
      return { args: ["ls-remote", "ssh://host.invalid/repo"] };
    },
  };
  for (const [name, arrange] of Object.entries(cases)) {
    it(`does not start ${name}`, (t) => {
      const dir = twoCommits();
      const { trap, marker } = setTrap();
      const { args, extra, times = 1 } = arrange(dir, trap);
      const control = () => {
        for (let i = 0; i < times; i++) ordinary(dir, args, extra);
      };
      check(t, { dir, marker, extra, control });
    });
  }

  it("does not start core.pager", (t) => {
    const dir = twoCommits();
    const { trap, marker } = setTrap();
    git(dir, ["config", "core.pager", trap]);
    // Git starts a pager only on a terminal; script(1) from util-linux gives the control one.
    const control = () => {
      if (process.platform !== "linux") return;
      spawnSync("script", ["-qec", `git -C '${dir}' log`, "/dev/null"], { env, input: "" });
    };
    check(t, { dir, marker, control });
  });

  it("does not start gpg.program for a signed commit", (t) => {
    const dir = twoCommits();
    const { trap, marker } = setTrap();
    const raw = git(dir, ["cat-file", "commit", "HEAD"]);
    const signature =
      "gpgsig -----BEGIN PGP SIGNATURE-----\n \n AAAA\n -----END PGP SIGNATURE-----";
    const signed = execFileSync(
      "git",
      ["-C", dir, "hash-object", "-t", "commit", "-w", "--stdin"],
      {
        env,
        input: raw.replace("\n\n", `\n${signature}\n\n`),
        encoding: "utf8",
      },
    ).trim();
    git(dir, ["update-ref", "refs/heads/main", signed]);
    git(dir, ["config", "gpg.program", trap]);
    git(dir, ["config", "log.showSignature", "true"]);
    check(t, { dir, marker, control: () => ordinary(dir, ["log"]) });
  });

  it("does not fetch what a partial clone is missing", (t) => {
    const source = twoCommits();
    git(source, ["config", "uploadpack.allowFilter", "true"]);
    const dir = join(root, `partial${++counter}`);
    const from = pathToFileURL(source).href;
    execFileSync("git", ["clone", "-q", "--filter=tree:0", "--no-checkout", from, dir], {
      env,
      stdio: "ignore",
    });
    const { trap, marker } = setTrap();
    git(dir, ["config", "remote.origin.uploadpack", trap]);
    assert.match(run([dir], goals).stdout, /commit messages only/);
    assert.equal(existsSync(marker), false, "the script started the program");
    check(t, { dir, marker, control: () => ordinary(dir, ["log", "-p"]) });
  });
});
