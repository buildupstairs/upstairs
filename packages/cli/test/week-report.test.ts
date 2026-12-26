import { execFile, execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import {
  renderParked,
  renderPlan,
  renderRuns,
  type ParkedIdea,
  type PlanItem,
  type Run,
} from "@upstairs/core";
import { afterEach, describe, expect, it } from "vitest";
import { copy } from "../src/copy.ts";
import { run } from "../src/main.ts";
import { makeIo, snapshotTree, tempDir, type MakeIoOptions, type TestIo } from "./helpers.ts";

// `npx upstairs week` (the founder, 2026-12-24): what git and runs.md say about the week, held
// against the plan. Real throwaway repositories, no network.

const c = copy.week.report;
const WEEK = "2026-12-21";
const LAST = "2026-12-14";
/** Thursday of that week, local time: the founder's own day decides. */
const NOW = new Date(2026, 11, 24, 12);
const at = (day: number, hour = 12, minute = 0): Date => new Date(2026, 11, day, hour, minute);

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

const gitEnv: NodeJS.ProcessEnv = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Claude",
  GIT_AUTHOR_EMAIL: "noreply@example.com",
  GIT_COMMITTER_NAME: "Claude",
  GIT_COMMITTER_EMAIL: "noreply@example.com",
};
for (const name of ["GIT_SSH", "GIT_SSH_COMMAND", "GIT_EXTERNAL_DIFF", "GIT_PAGER", "PAGER"]) {
  delete gitEnv[name];
}

function git(dir: string, args: string[], extra: NodeJS.ProcessEnv = {}): string {
  return execFileSync("git", ["-C", dir, ...args], {
    env: { ...gitEnv, ...extra },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

async function folder(): Promise<string> {
  const dir = await tempDir();
  dirs.push(dir);
  return dir;
}

async function repo(): Promise<string> {
  const dir = await folder();
  git(dir, ["init", "-q", "-b", "main"]);
  return dir;
}

let count = 0;
type CommitOptions = { file?: string; when?: Date; committed?: Date; body?: string };

async function commit(dir: string, message: string, opts: CommitOptions = {}): Promise<void> {
  const { file = `f${++count}.txt`, when = at(22), committed = when, body } = opts;
  await mkdir(dirname(join(dir, file)), { recursive: true });
  await writeFile(join(dir, file), `${++count}`);
  git(dir, ["add", "--", file]);
  git(dir, ["commit", "-q", "-m", message, ...(body === undefined ? [] : ["-m", body])], {
    GIT_AUTHOR_DATE: when.toISOString(),
    GIT_COMMITTER_DATE: committed.toISOString(),
  });
}

const ITEMS: PlanItem[] = [
  { id: "P1", text: "Make sign-up work on a phone", done: false },
  { id: "P2", text: "Send invoices by email", done: true },
  { id: "P3", text: "Publish three onboarding articles", done: false },
];
const planText = (items = ITEMS, week = WEEK): string =>
  renderPlan({ week_start: week, small_minutes: 30, items, notes: "" });

const logged = (task: string, more: Partial<Run> = {}): Run => ({
  id: `A${++count}`,
  date: "2026-12-22",
  status: "done",
  source: "codex-mcp-client",
  task,
  text: "",
  ...more,
});
const idea = (id: string, text: string): ParkedIdea => ({
  id,
  date: WEEK,
  status: "open",
  plan_week: WEEK,
  reason: "not on this week's plan",
  text,
});

async function put(dir: string, name: string, text: string): Promise<void> {
  await mkdir(dirname(join(dir, "upstairs", name)), { recursive: true });
  await writeFile(join(dir, "upstairs", name), text);
}

/** A repository with this week's plan in upstairs/, not committed. */
async function planned(): Promise<string> {
  const dir = await repo();
  await put(dir, "plan.md", planText());
  return dir;
}

async function week(
  dir: string,
  args: string[] = [],
  opts: MakeIoOptions = {},
): Promise<{ code: number; io: TestIo; text: string }> {
  const env = { ...gitEnv, XDG_CONFIG_HOME: join(dir, "no-config"), ...opts.env };
  const io = makeIo(dir, { now: () => NOW, ...opts, env });
  const code = await run(["week", ...args], io);
  return { code, io, text: io.stdout.join("\n") };
}

/** The lines under a heading, up to the next line that is not indented. */
function under(io: TestIo, heading: string): string[] {
  const start = io.stdout.indexOf(heading);
  if (start < 0) throw new Error(`no "${heading}" in\n${io.stdout.join("\n")}`);
  const rest = io.stdout.slice(start + 1);
  const end = rest.findIndex((l) => !l.startsWith("  "));
  return end < 0 ? rest : rest.slice(0, end);
}

describe("upstairs week", () => {
  it("holds the week against the plan, each kind of belonging in its own words", async () => {
    const dir = await planned();
    await put(dir, "runs.md", renderRuns([logged("wrote the invoice email", { plan_item: "P2" })]));
    await put(dir, "parked.md", renderParked([idea("I2", "Dark mode")]));
    await commit(dir, "fix: email field zooms the page on phones");
    await commit(dir, "feat(P2): write the invoice PDF");
    await commit(dir, "feat: dark mode");
    const { code, io } = await week(dir);
    expect([code, io.stderr]).toEqual([0, []]);
    expect(io.stdout).toEqual([
      "Week of 2026-12-21, so far: 3 changes, merges left out. A squash merge can count twice.",
      'A "looks like" is a guess from commit messages and file names.',
      "",
      "P1 Make sign-up work on a phone",
      "  looks like: fix: email field zooms the page on phones [phone]",
      "P2 Send invoices by email (done)",
      "  Codex logged: wrote the invoice email",
      "  feat(P2): write the invoice PDF",
      "P3 Publish three onboarding articles",
      "  Nothing that looks like this item",
      "",
      "Not on your plan",
      "  feat: dark mode",
      "",
      "Parked, and built anyway",
      "  I2 Dark mode, looks like: feat: dark mode",
      "",
      "To share:",
      "My week: 3 changes, 1 on my plan, 1 that looks like it, 1 not on it.",
    ]);
  });

  it("reads every branch, counts a commit once and says what is on no main branch", async () => {
    const dir = await planned();
    await commit(dir, "start");
    git(dir, ["switch", "-q", "-c", "feat/pdf"]);
    await commit(dir, "invoice pdf");
    await commit(dir, "invoice footer");
    git(dir, ["branch", "feat/copy"]);
    git(dir, ["switch", "-q", "main"]);
    git(dir, ["merge", "-q", "--no-ff", "-m", "Merge feat/none", "main"]);
    const { io, text } = await week(dir);
    expect(io.stdout[0]).toContain("3 changes");
    expect(under(io, c.branches)).toEqual(["  feat/copy: 2 changes", "  feat/pdf: 2 changes"]);
    expect(text).not.toContain("Merge");
  });

  it("reads remote branches, and counts local and remote work once", async () => {
    const source = await repo();
    await commit(source, "start");
    git(source, ["switch", "-q", "-c", "feat/far"]);
    await commit(source, "far away");
    git(source, ["switch", "-q", "main"]);
    const dir = join(await folder(), "clone");
    git(source, ["clone", "-q", source, dir]);
    await put(dir, "plan.md", planText());
    const { io } = await week(dir);
    expect(io.stdout[0]).toContain("2 changes");
    expect(under(io, c.branches)).toEqual(["  feat/far: 1 change"]);
  });

  it("counts a rebased copy once and leaves out old work rebased this week", async () => {
    const dir = await planned();
    await commit(dir, "start", { when: at(1) });
    git(dir, ["switch", "-q", "-c", "side"]);
    await commit(dir, "copied", { file: "same.txt" });
    git(dir, ["switch", "-q", "main"]);
    await commit(dir, "between");
    git(dir, ["cherry-pick", "side"], { GIT_COMMITTER_DATE: at(23).toISOString() });
    await commit(dir, "written long ago", { when: at(3), committed: at(22) });
    const { io, text } = await week(dir);
    expect(io.stdout[0]).toContain("2 changes");
    expect(text).not.toContain("written long ago");
    expect(text).not.toContain(c.branches);
  });

  it("starts on Monday at midnight, local time, and --last is the week before", async () => {
    const dir = await planned();
    await put(dir, `weeks/${LAST}.md`, planText([{ ...ITEMS[0]!, text: "Old webinar" }], LAST));
    await commit(dir, "too old", { when: at(13, 23, 59) });
    await commit(dir, "webinar one", { when: at(14, 0, 0) });
    await commit(dir, "sunday night", { when: at(20, 23, 59) });
    await commit(dir, "monday", { when: at(21, 0, 0) });
    const now = await week(dir);
    expect(under(now.io, c.off("plan"))).toEqual(["  monday"]);
    const last = await week(dir, ["--last"]);
    expect(last.io.stdout[0]).toContain("Week of 2026-12-14: 2 changes");
    expect(under(last.io, "P1 Old webinar")).toEqual(["  looks like: webinar one [webinar]"]);
    expect(under(last.io, c.off("plan"))).toEqual(["  sunday night"]);
  });

  it("asks for goals when the week before has no kept plan", async () => {
    const dir = await planned();
    await commit(dir, "webinar", { when: at(15) });
    const { io, code } = await week(dir, ["--last"], { typed: [["Webinar"]] });
    expect(code).toBe(0);
    expect(io.asked).toEqual([c.askWeek(LAST)]);
    expect(under(io, "Goal 1 Webinar")).toEqual(["  looks like: webinar [webinar]"]);
  });

  it("leaves out commits that only touch upstairs/ or AGENTS.md", async () => {
    const dir = await planned();
    await commit(dir, "week plan", { file: "upstairs/notes.md" });
    await commit(dir, "rules", { file: "AGENTS.md" });
    expect((await week(dir)).io.stdout).toEqual([c.title(WEEK, true), c.onlyOwn]);
    await commit(dir, "both", { file: "src/upstairs/a.ts" });
    expect(under((await week(dir)).io, c.off("plan"))).toEqual(["  both"]);
  });

  it("knows the company folder below the top of the repository", async () => {
    const top = await repo();
    const dir = join(top, "shop");
    await put(dir, "company.md", "");
    await put(dir, "plan.md", planText());
    await commit(top, "week plan", { file: "shop/upstairs/notes.md" });
    await commit(top, "other", { file: "upstairs/a.ts" });
    git(top, ["config", "diff.relative", "true"]);
    expect(under((await week(dir)).io, c.off("plan"))).toEqual(["  other"]);
  });

  it("names an AI tool only when it logged, never from an author, a trailer or a branch", async () => {
    const dir = await planned();
    await commit(dir, "start");
    git(dir, ["switch", "-q", "-c", "claude/fix-login"]);
    await commit(dir, "login", { body: "Co-Authored-By: Claude <noreply@example.com>" });
    const { text, io } = await week(dir);
    expect(text).not.toMatch(/claude/i);
    expect(under(io, c.branches)).toEqual(["  .../fix-login: 1 change"]);
  });

  it("shows who logged, never the minutes, and a blocked run as blocked", async () => {
    const dir = await planned();
    await put(
      dir,
      "runs.md",
      renderRuns([
        logged("form", { plan_item: "P1", minutes: 47, source: "claude-code" }),
        logged("keyboard", { plan_item: "P1", status: "blocked", source: "my-bot" }),
        logged("last week", { plan_item: "P1", date: "2026-12-20" }),
        logged("logo"),
      ]),
    );
    const { io, text } = await week(dir);
    expect(under(io, "P1 Make sign-up work on a phone")).toEqual([
      "  Claude Code logged: form",
      "  my-bot logged as blocked: keyboard",
    ]);
    expect(under(io, c.off("plan"))).toEqual(["  Codex logged: logo"]);
    expect(text).not.toMatch(/47|minute|last week/);
  });

  it("names a source as the Desk does", async () => {
    const dir = await planned();
    const by = (source: string): Run => logged("form", { plan_item: "P1", source });
    await put(
      dir,
      "runs.md",
      renderRuns([by("codex"), by("Claude Code (claude-code)"), by("juno via openai-mcp")]),
    );
    expect(under((await week(dir)).io, "P1 Make sign-up work on a phone")).toEqual([
      "  Codex logged: form",
      "  Claude Code logged: form",
      "  juno via ChatGPT logged: form",
    ]);
  });

  it("reads commits on a detached HEAD, which no branch holds", async () => {
    const dir = await planned();
    await commit(dir, "start");
    git(dir, ["switch", "-q", "--detach"]);
    expect((await week(dir)).text).not.toContain(c.branches);
    await commit(dir, "lost work");
    const { io } = await week(dir);
    expect(io.stdout[0]).toContain("2 changes");
    expect(under(io, c.branches)).toEqual([`  ${c.branch(c.detached, 1)}`]);
  });

  it("keeps the last line to counts", async () => {
    const dir = await planned();
    await commit(dir, "secret subject");
    const { io } = await week(dir);
    expect(io.stdout.at(-1)).toBe(
      "My week: 1 change, 0 on my plan, 0 that look like it, 1 not on it.",
    );
  });

  it("shows at most five lines per group and says how many more", async () => {
    const dir = await planned();
    await commit(dir, "start", { when: at(1) });
    for (let i = 0; i < 9; i++) await commit(dir, `logger ${i}`);
    for (let i = 0; i < 7; i++) {
      git(dir, ["switch", "-q", "-c", `feat/${i}`, "main"]);
      await commit(dir, "side");
    }
    const { io } = await week(dir);
    expect(under(io, c.off("plan"))).toHaveLength(6);
    expect(under(io, c.off("plan")).at(-1)).toBe("  and 5 more");
    expect(under(io, c.branches).at(-1)).toBe("  and 2 more branches");
  });

  /** A week with `size` items, six changes for each, nine beside the plan and seven branches. */
  async function busy(size: number): Promise<{ io: TestIo; ids: string[] }> {
    const dir = await planned();
    const items = Array.from({ length: size }, (_, i) => ({
      id: `P${i + 1}`,
      text: `Topic${"abcdefghijklmnop"[i]} work`,
      done: false,
    }));
    await put(dir, "plan.md", planText(items));
    await commit(dir, "start", { when: at(1) });
    for (let i = 0; i < 9; i++) await commit(dir, `logger ${i}`);
    for (let i = 0; i < 6 * size; i++) {
      await commit(dir, `topic${"abcdefghijklmnop"[i % size]} step ${i}`);
    }
    for (let i = 0; i < 7; i++) {
      git(dir, ["switch", "-q", "-c", `feat/${i}`, "main"]);
      await commit(dir, `side ${i}`);
    }
    return { io: (await week(dir)).io, ids: items.map((i) => i.id) };
  }

  it("shares 40 lines out, and uses them", async () => {
    const { io, ids } = await busy(5);
    expect(io.stdout.length).toBeLessThanOrEqual(40);
    expect(io.stdout.length).toBeGreaterThanOrEqual(37);
    for (const id of ids) {
      const at = io.stdout.findIndex((l) => l.startsWith(`${id} `));
      expect(io.stdout.slice(at + 1, at + 3).every((l) => l.startsWith("  looks like"))).toBe(true);
    }
  });

  it("keeps two lines for each item when there are many", async () => {
    const { io, ids } = await busy(8);
    expect(io.stdout.length).toBeLessThanOrEqual(40);
    for (const id of ids) {
      const at = io.stdout.findIndex((l) => l.startsWith(`${id} `));
      expect(io.stdout[at + 1]).toMatch(/^ {2}looks like/);
      expect(io.stdout[at + 2]).toMatch(/^ {2}looks like/);
    }
  });

  it("puts the same message on one line", async () => {
    const dir = await planned();
    for (let i = 0; i < 3; i++) await commit(dir, "wip");
    expect(under((await week(dir)).io, c.off("plan"))).toEqual(["  wip (3 times)"]);
  });

  it("keeps escape codes and control characters off the screen", async () => {
    const dir = await repo();
    const bad = "\u001b[2J\u001b]0;pwn\u0007\u202e";
    await put(dir, "plan.md", planText([{ id: "P1", text: `Webinar ${bad}`, done: false }]));
    await put(dir, "parked.md", renderParked([idea("I1", `Dark mode ${bad}`)]));
    const source = `bot${bad}`;
    await put(dir, "runs.md", renderRuns([logged(`talk ${bad}`, { source, plan_item: "P1" })]));
    await commit(dir, `webinar ${bad} page`, { file: "a\u001b[31m.txt" });
    await commit(dir, `dark mode ${bad}`);
    const { io, text } = await week(dir);
    expect(io.stderr).toEqual([]);
    expect(text).toContain("webinar page");
    expect(text).toContain("bot logged: talk");
    // eslint-disable-next-line no-control-regex
    expect(text).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202e]|pwn|\[2J/);
  });

  it("writes nothing", async () => {
    const dir = await planned();
    await commit(dir, "invoice");
    const before = await snapshotTree(dir);
    const gitBefore = await snapshotTree(join(dir, ".git"));
    await week(dir);
    await week(dir, ["--last"], { typed: [["Webinar"]] });
    expect(await snapshotTree(dir)).toEqual(before);
    expect(await snapshotTree(join(dir, ".git"))).toEqual(gitBefore);
  });

  it("runs without a terminal when there is a plan", async () => {
    const dir = await planned();
    await commit(dir, "invoice");
    expect((await week(dir, [], { terminal: false })).code).toBe(0);
  });

  it("says that the plan is of an older week, or of a week to come", async () => {
    const dir = await planned();
    await commit(dir, "webinar", { when: at(15) });
    await commit(dir, "today");
    await put(dir, "plan.md", planText(ITEMS, LAST));
    const old = await week(dir);
    expect(old.text).toContain(copy.status.oldWeek(LAST));
    expect(under(old.io, c.off("plan"))).toEqual(["  webinar"]);
    await put(dir, "plan.md", planText(ITEMS, "2026-12-28"));
    const next = await week(dir);
    expect([next.code, next.io.stdout]).toEqual([0, [c.notStarted("2026-12-28")]]);
  });

  it("answers wrong arguments with a usage line", async () => {
    const dir = await planned();
    const { code, io } = await week(dir, ["--last", "now"]);
    expect([code, io.stderr]).toEqual([
      2,
      [copy.unexpectedArgument("week", "now"), copy.week.usage],
    ]);
  });
});

describe("upstairs week without a plan", () => {
  async function fresh(): Promise<string> {
    const dir = await repo();
    await mkdir(join(dir, "upstairs"));
    return dir;
  }

  it("asks for up to three goals first and looks at the last 7 days", async () => {
    const dir = await fresh();
    await commit(dir, "too old", { when: at(16) });
    await commit(dir, "pricing table", { when: at(18) });
    await commit(dir, "logo");
    const { code, io } = await week(dir, [], { typed: [["Ship the pricing page", "Webinar"]] });
    expect(code).toBe(0);
    expect(io.asked).toEqual([c.askDays]);
    expect(io.stdout).toEqual([
      "",
      "Your last 7 days: 2 changes, merges left out. A squash merge can count twice.",
      'A "looks like" is a guess from commit messages and file names.',
      "",
      "Goal 1 Ship the pricing page",
      "  looks like: pricing table [pricing]",
      "Goal 2 Webinar",
      "  Nothing that looks like this goal",
      "",
      "Not on your goals",
      "  logo",
      "",
      "To share:",
      "My last 7 days: 2 changes, 1 that looks like my 2 goals, 1 on something else.",
    ]);
  });

  it("asks once more, then stops without showing a commit", async () => {
    const dir = await fresh();
    await commit(dir, "secret subject");
    const { code, io, text } = await week(dir, [], { typed: [[], ["\u001b[31m"]] });
    expect(code).toBe(0);
    expect(io.asked).toEqual([c.askDays, c.askAgain]);
    expect(io.stdout).toEqual([c.noGoals]);
    expect(text).not.toContain("secret");
    const stopped = await week(dir, [], { typed: [undefined] });
    expect([stopped.code, stopped.io.stdout]).toEqual([1, [c.noGoals]]);
  });

  it("takes the first three of more goals", async () => {
    const dir = await fresh();
    await commit(dir, "webinar");
    const { text } = await week(dir, [], { typed: [["Logo", "Pricing", "Webinar", "Podcast"]] });
    expect(text).toContain("Goal 3 Webinar\n  looks like: webinar");
    expect(text).not.toContain("Podcast");
  });

  it("looks for git before it asks for the goals", async () => {
    const dir = await folder();
    await mkdir(join(dir, "upstairs"));
    const { code, io } = await week(dir, [], { env: { GIT_CEILING_DIRECTORIES: dirname(dir) } });
    expect([code, io.asked, io.stderr]).toEqual([1, [], [c.notRepo]]);
  });

  it("needs a terminal for the goals", async () => {
    const { code, io } = await week(await fresh(), [], { terminal: false });
    expect([code, io.stderr]).toEqual([1, [c.noTerminal]]);
  });
});

describe("upstairs week when something does not read", () => {
  it("names the line of a plan that does not read", async () => {
    const dir = await planned();
    await put(dir, "plan.md", "---\nweek_start: 2026-12-22\n---\n");
    const { code, io } = await week(dir);
    expect(code).toBe(1);
    expect(io.stderr.join("\n")).toContain("2026-12-22 is not a Monday");
    expect(io.stdout).toEqual([]);
  });

  it("still shows the week without a runs.md that does not read, and says so", async () => {
    const dir = await planned();
    await commit(dir, "invoice");
    await put(dir, "runs.md", "# Runs\n\n## nonsense\n");
    const { code, io, text } = await week(dir);
    expect(code).toBe(1);
    expect(io.stderr[0]).toContain("upstairs/runs.md");
    expect(io.stderr.at(-1)).toBe(c.withoutFile("upstairs/runs.md"));
    expect(text).toContain("invoice");
  });

  it("refuses a folder of a newer format, and a project without upstairs/", async () => {
    const dir = await planned();
    await put(dir, ".upstairs-format", "9\n");
    expect((await week(dir)).io.stderr).toEqual([copy.formatTooNew]);
    expect((await week(await repo())).io.stderr).toEqual([copy.team.noFolder]);
  });

  it("says so for a folder without git, and for a quiet week", async () => {
    const dir = await folder();
    await put(dir, "plan.md", planText());
    const none = await week(dir, [], { env: { GIT_CEILING_DIRECTORIES: dirname(dir) } });
    expect([none.code, none.io.stderr]).toEqual([1, [c.notRepo]]);
    const quiet = await planned();
    expect((await week(quiet)).io.stdout).toEqual([c.title(WEEK, true), c.quiet(WEEK, true)]);
    await commit(quiet, "long ago", { when: at(1) });
    expect((await week(quiet)).io.stdout).toEqual([c.title(WEEK, true), c.quiet(WEEK, true)]);
  });

  it("says so when git is missing", async () => {
    const dir = await planned();
    const { code, io } = await week(dir, [], { env: { PATH: join(dir, "nothing"), Path: "" } });
    expect([code, io.stderr]).toEqual([1, [c.noGit]]);
  });

  it("does not call a week quiet when it could not read the history", async () => {
    const dir = await planned();
    await commit(dir, "first");
    const first = git(dir, ["rev-parse", "HEAD"]).trim();
    await commit(dir, "second");
    await rm(join(dir, ".git", "objects", first.slice(0, 2), first.slice(2)), { force: true });
    const { code, io } = await week(dir);
    expect([code, io.stdout, io.stderr]).toEqual([1, [], [c.unreadable]]);
  });

  it("says when a clone is shallow and ignores the file list of its cut-off commit", async () => {
    const source = await repo();
    await commit(source, "start", { file: "webinar.txt" });
    await commit(source, "unrelated");
    const dir = join(await folder(), "clone");
    git(source, ["clone", "-q", "--depth", "1", pathToFileURL(source).href, dir]);
    await put(dir, "plan.md", planText([{ id: "P1", text: "Webinar", done: false }]));
    const { io, text } = await week(dir);
    expect(text).toContain(c.shallow);
    expect(under(io, "P1 Webinar")).toEqual([c.nothing("plan")]);
  });

  it("bounds what it reads in a very large repository", async () => {
    const dir = await planned();
    const when = Math.floor(at(22).getTime() / 1000);
    let stream = "";
    for (let i = 0; i < 2100; i++) {
      const message = `change ${i}`;
      stream += `commit refs/heads/main\ncommitter A <a@example.com> ${when + i} +0000\ndata ${message.length}\n${message}\n`;
    }
    execFileSync("git", ["-C", dir, "fast-import", "--quiet"], { env: gitEnv, input: stream });
    const { io, text } = await week(dir);
    expect(text).toContain(c.truncated(2000));
    expect(io.stdout[0]).toContain("the newest 2000 changes");
    expect(io.stdout.at(-1)).toMatch(/^My week: the newest 2000 changes, 0 on my plan/);
    const last = await week(dir, ["--last"], { typed: [["Webinar"]] });
    expect(last.io.stdout.slice(-2)).toEqual([c.truncated(2000), c.noneThere]);
  });
});

// Each trap is a program a repository's config names. The control shows first that an ordinary git
// call starts it here; without that, "the command did not start it" proves nothing. CI sets
// WEEK_TRAPS_MUST_FIRE, so a control that stays quiet fails there instead of being skipped.
describe.skipIf(process.platform === "win32")("programs a repository configures", () => {
  const exec = promisify(execFile);

  async function trapped(): Promise<{ dir: string; trap: string; marker: string }> {
    const dir = await planned();
    await commit(dir, "first", { file: "a.txt" });
    await commit(dir, "invoice", { file: "a.txt" });
    const away = await folder();
    const [trap, marker] = [join(away, "trap.sh"), join(away, "marker")];
    writeFileSync(trap, `#!/bin/sh\ntouch '${marker}'\nexit 1\n`);
    chmodSync(trap, 0o755);
    return { dir, trap, marker };
  }

  async function check(dir: string, marker: string, control: string[], skip: () => void) {
    spawnSync("git", ["-C", dir, ...control], { env: gitEnv, input: "" });
    const fired = existsSync(marker);
    rmSync(marker, { force: true });
    const { text } = await week(dir);
    expect(existsSync(marker)).toBe(false);
    expect(text).toContain("invoice");
    if (process.env.WEEK_TRAPS_MUST_FIRE) expect(fired).toBe(true);
    else if (!fired) skip();
  }

  it("does not start a diff's textconv", async (t) => {
    const { dir, trap, marker } = await trapped();
    await writeFile(join(dir, ".git", "info", "attributes"), "* diff=trap\n");
    git(dir, ["config", "diff.trap.textconv", trap]);
    await check(dir, marker, ["log", "-p"], () => t.skip());
  });

  it("does not start gpg.program for a signed commit", async (t) => {
    const { dir, trap, marker } = await trapped();
    const raw = git(dir, ["cat-file", "commit", "HEAD"]);
    const signature =
      "gpgsig -----BEGIN PGP SIGNATURE-----\n \n AAAA\n -----END PGP SIGNATURE-----";
    const file = join(dirname(trap), "commit");
    await writeFile(file, raw.replace("\n\n", `\n${signature}\n\n`));
    const { stdout } = await exec("git", ["-C", dir, "hash-object", "-t", "commit", "-w", file], {
      env: gitEnv,
    });
    git(dir, ["update-ref", "refs/heads/main", stdout.trim()]);
    git(dir, ["config", "gpg.program", trap]);
    git(dir, ["config", "log.showSignature", "true"]);
    await check(dir, marker, ["log"], () => t.skip());
  });

  it("does not fetch what a partial clone is missing", async (t) => {
    const { dir: source, trap, marker } = await trapped();
    git(source, ["config", "uploadpack.allowFilter", "true"]);
    const dir = join(await folder(), "partial");
    const from = pathToFileURL(source).href;
    git(source, ["clone", "-q", "--filter=tree:0", "--no-checkout", from, dir]);
    await put(dir, "plan.md", planText());
    git(dir, ["config", "remote.origin.uploadpack", trap]);
    expect((await week(dir)).text).toContain(c.noFiles);
    await check(dir, marker, ["log", "-p"], () => t.skip());
  });
});

describe("the offer at the end of init", () => {
  it("is the last line in a git project, and is left out without git", async () => {
    const dir = await repo();
    const io = makeIo(dir, { now: () => NOW });
    expect(await run(["init"], io)).toBe(0);
    expect(io.stdout.slice(-2)).toEqual([copy.init.next, copy.init.offerWeek]);
    const plain = makeIo(await folder(), { now: () => NOW });
    expect(await run(["init"], plain)).toBe(0);
    expect(plain.stdout.at(-1)).toBe(copy.init.next);
  });
});
