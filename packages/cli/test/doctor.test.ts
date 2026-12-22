import { cp, mkdir, readFile, rm, symlink, unlink, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { copy, plainIssue } from "../src/copy.ts";
import { run } from "../src/main.ts";
import { CLI_VERSION } from "../src/version.ts";
import { makeIo, snapshotTree, tempDir, tempRepo, type TestIo } from "./helpers.ts";

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

async function track(dir: Promise<string>): Promise<string> {
  const d = await dir;
  dirs.push(d);
  return d;
}

const LUMEN = join(import.meta.dirname, "../../core/test/fixtures/lumen/upstairs");
const PASSED = "upstairs found no problems.";
const ONE =
  "upstairs found 1 problem. Fix it as its line says, then run npx upstairs doctor again.";
const many = (n: number): string =>
  `upstairs found ${n} problems. Fix them as the lines say, then run npx upstairs doctor again.`;
const STALE = (path: string): string => `${path} is out of date. Run npx upstairs team apply.`;
const NOT_SHIPPED = (skill: string): string =>
  `The ${skill} skill is not shipped yet, so the agents that list it work without it.`;
// A skill name upstairs never ships. Lumen's own skills all ship since P3 Task 4.
const UNSHIPPED = "unshipped-skill";
const BUILDER_FIX =
  "Ask the founder whether to give P1 another agent in upstairs/plan.md, or to add juno to the team with the upstairs-team-builder skill.";
const ACCEPT_FIX =
  "Ask the founder whether to give P1 another agent in upstairs/plan.md, or to accept juno with npx upstairs team accept juno.";
const NO_IMPORT =
  "CLAUDE.md does not import AGENTS.md, so Claude Code does not see the upstairs rules. Run npx upstairs team apply.";
const NOT_CHECKED =
  "upstairs checks the generated files and the skills once the files in upstairs/ have no issues.";

async function cli(cwd: string, ...argv: string[]): Promise<{ code: number; io: TestIo }> {
  const io = makeIo(cwd);
  const code = await run(argv, io);
  return { code, io };
}

async function doctor(
  cwd: string,
  opts: { nodeVersion?: string; args?: string[]; now?: Date } = {},
): Promise<{ code: number; io: TestIo; lines: string[] }> {
  const { now } = opts;
  const io = makeIo(cwd, {
    ...(opts.nodeVersion === undefined ? {} : { nodeVersion: opts.nodeVersion }),
    ...(now === undefined ? {} : { now: () => now }),
  });
  const code = await run(["doctor", ...(opts.args ?? [])], io);
  return { code, io, lines: io.stdout };
}

/** The lines that are neither `ok` nor the summary. */
function problems(lines: string[]): string[] {
  return lines.filter((l) => !l.startsWith("ok  ") && !l.startsWith("upstairs found "));
}

async function edit(root: string, rel: string, from: string, to: string): Promise<void> {
  const path = join(root, rel);
  const text = await readFile(path, "utf8");
  if (!text.includes(from)) throw new Error(`${rel} has no ${from}`);
  await writeFile(path, text.replace(from, to));
}

/** `init`, then the whole Lumen company folder, then `team apply`: a set-up Lumen repo. */
async function lumenRepo(opts: { claude?: boolean } = {}): Promise<string> {
  const root = await track(tempRepo());
  if (opts.claude !== false) await mkdir(join(root, ".claude"));
  expect((await cli(root, "init")).code).toBe(0);
  await cp(LUMEN, join(root, "upstairs"), { recursive: true });
  expect((await cli(root, "team", "apply")).code).toBe(0);
  return root;
}

/** Lists UNSHIPPED in Juno's skills and applies the team again. */
async function listUnshipped(root: string): Promise<void> {
  await edit(
    root,
    "upstairs/agents/juno.md",
    "  - writing-rules\n",
    `  - writing-rules\n  - ${UNSHIPPED}\n`,
  );
  expect((await cli(root, "team", "apply")).code).toBe(0);
}

describe("upstairs doctor, the company topics (C3 1.1)", () => {
  // An agent's line by default; a founder line is written on purpose (decision 761).
  const fact = (text: string): string => `- ${text} (ai, 2026-12-14, cli)\n`;
  async function topic(root: string, slug: string, ...lines: string[]): Promise<void> {
    await writeRaw(root, slug, lines.map(fact).join(""));
  }
  async function writeRaw(root: string, slug: string, body: string): Promise<void> {
    await writeFile(
      join(root, "upstairs/memory", `${slug}.md`),
      `---\ntitle: ${slug}\nupdated: 2026-12-14\n---\n${body}`,
    );
  }

  it("names the topics that have no file yet in an ok line, and passes", async () => {
    const root = await lumenRepo();
    await topic(root, "quality", "All: one call to action");
    await topic(root, "lessons", "juno: no emoji");
    const { code, lines } = await doctor(root);
    expect(lines).toContain(
      `ok  ${copy.doctor.topics(["brand-voice", "brand-avoid", "brand-visual"])}`,
    );
    expect(problems(lines)).toEqual([]);
    expect(code).toBe(0);
  });

  it("says all five are there when they are", async () => {
    const root = await lumenRepo();
    for (const slug of ["brand-voice", "brand-avoid", "brand-visual"])
      await topic(root, slug, "warm");
    await topic(root, "quality", "Article: under 1,200 words");
    await topic(root, "lessons", "All: no emoji");
    const { lines } = await doctor(root);
    expect(lines).toContain(`ok  ${copy.doctor.topics([])}`);
  });

  it("names a quality line without a kind and a lesson for an agent not on the team", async () => {
    const root = await lumenRepo();
    await topic(root, "quality", "under 800 words", "Article: under 1,200 words");
    await topic(root, "lessons", "sage: be brief");
    const { code, lines } = await doctor(root);
    expect(problems(lines)).toEqual([
      copy.doctor.unscopedQuality("upstairs/memory/quality.md", "under 800 words"),
      copy.doctor.unscopedLesson("upstairs/memory/lessons.md", "sage: be brief", "juno"),
    ]);
    expect(code).toBe(1);
  });

  it("names a quality line whose scope is no kind of work, like Alle: or Artikel: (Reviewer M3)", async () => {
    const root = await lumenRepo();
    await topic(
      root,
      "quality",
      "Alle: Sie statt du",
      "Artikel: under 1,200 words",
      "Email: no emoji",
    );
    await topic(root, "lessons", "All: no emoji");
    const { code, lines } = await doctor(root);
    expect(problems(lines)).toEqual([
      copy.doctor.unscopedQuality("upstairs/memory/quality.md", "Alle: Sie statt du"),
      copy.doctor.unscopedQuality("upstairs/memory/quality.md", "Artikel: under 1,200 words"),
    ]);
    expect(code).toBe(1);
  });

  it("says the founder decides on a founder line, and gives no rewrite (decision 761)", async () => {
    const root = await lumenRepo();
    await writeRaw(
      root,
      "quality",
      "- Reply: name the studio's question first. (founder, 2026-11-16, interview)\n" +
        "- Reply: keep it short. (ai, 2026-11-16, run)\n" +
        "- Reply: no emoji\n",
    );
    await writeRaw(root, "lessons", "- sage: be brief (founder, 2026-11-16, cli)\n");
    const { code, lines } = await doctor(root);
    const quality = "upstairs/memory/quality.md";
    expect(problems(lines)).toEqual([
      copy.doctor.founderQuality(quality, "Reply: name the studio's question first."),
      copy.doctor.unscopedQuality(quality, "Reply: keep it short."),
      copy.doctor.unscopedQuality(quality, "Reply: no emoji"),
      copy.doctor.founderLesson("upstairs/memory/lessons.md", "sage: be brief"),
    ]);
    // The founder's note names no new prefix to write and no example line.
    for (const note of [problems(lines)[0], problems(lines)[3]]) {
      expect(note).toContain("the founder decides");
      expect(note).not.toMatch(/Start the line|like "/);
    }
    // The closing line counts the founder's two apart from the two others can fix.
    expect(lines.at(-1)).toBe(copy.doctor.failedFounder(4, 2));
    expect(code).toBe(1);
  });

  it("closes with the founder line waiting for the founder, not with a fix (decision 764)", async () => {
    const root = await lumenRepo();
    await writeRaw(
      root,
      "quality",
      "- Reply: name the studio's question first. (founder, 2026-11-16, interview)\n",
    );
    const { code, lines } = await doctor(root);
    expect(problems(lines)).toHaveLength(1);
    const last = lines.at(-1) ?? "";
    expect(last).toBe(copy.doctor.failedFounder(1, 1));
    expect(last).toContain("waits for the founder");
    expect(last).not.toMatch(/Fix /);
    expect(code).toBe(1);
  });

  it("keeps the plain closing line when no problem is a founder line", async () => {
    const root = await lumenRepo();
    await topic(root, "quality", "under 800 words");
    const { lines } = await doctor(root);
    expect(lines.at(-1)).toBe(copy.doctor.failed(1));
  });
});

describe("upstairs doctor", () => {
  it("passes on a set-up Lumen repo", async () => {
    const root = await lumenRepo();
    const { code, io, lines } = await doctor(root);
    expect(io.stderr).toEqual([]);
    expect(lines).toEqual([
      "ok  Node 24.0.0",
      `ok  ${copy.doctor.version(CLI_VERSION)}`,
      `ok  Project root ${root}`,
      `ok  ${copy.doctor.format(1)}`,
      "ok  The files in upstairs/",
      `ok  ${copy.doctor.topics(["brand-voice", "brand-avoid", "brand-visual", "quality", "lessons"])}`,
      "ok  AGENTS.md",
      "ok  .claude/agents/juno.md",
      "ok  .agents/skills/upstairs-interview",
      "ok  .claude/skills/upstairs-interview",
      "ok  .agents/skills/upstairs-team-builder",
      "ok  .claude/skills/upstairs-team-builder",
      "ok  .agents/skills/writing-rules",
      "ok  .claude/skills/writing-rules",
      "ok  .agents/skills/seo-brief",
      "ok  .claude/skills/seo-brief",
      "ok  .agents/skills/article-writing",
      "ok  .claude/skills/article-writing",
      PASSED,
    ]);
    expect(code).toBe(0);
  });

  it("reports a skill that is not shipped as a notice, not as a problem", async () => {
    const root = await lumenRepo();
    await listUnshipped(root);
    const { code, lines } = await doctor(root);
    expect(problems(lines)).toEqual([NOT_SHIPPED(UNSHIPPED)]);
    expect(lines.at(-1)).toBe(PASSED);
    expect(code).toBe(0);
  });

  it("reports a CLAUDE.md without the import, and passes once team apply adds it", async () => {
    const root = await lumenRepo();
    await writeFile(join(root, "CLAUDE.md"), "# Ours\n\n```\n@AGENTS.md\n```\n");
    const { code, lines } = await doctor(root);
    expect(code).toBe(1);
    expect(problems(lines)).toEqual([NO_IMPORT]);
    expect(lines.at(-1)).toBe(ONE);

    expect((await cli(root, "team", "apply")).code).toBe(0);
    const fixed = await doctor(root);
    expect(fixed.code).toBe(0);
    expect(fixed.lines).toContain("ok  CLAUDE.md imports AGENTS.md");
    expect(fixed.lines.indexOf("ok  CLAUDE.md imports AGENTS.md")).toBe(
      fixed.lines.indexOf("ok  AGENTS.md") + 1,
    );
  });

  it("checks .claude/CLAUDE.md when there is no CLAUDE.md", async () => {
    const root = await lumenRepo();
    await writeFile(join(root, ".claude/CLAUDE.md"), "# Ours\n@AGENTS.md\n");
    const { code, lines } = await doctor(root);
    expect(code).toBe(1);
    expect(problems(lines)[0]).toBe(
      ".claude/CLAUDE.md does not import AGENTS.md, so Claude Code does not see the upstairs rules. Run npx upstairs team apply.",
    );
    expect((await cli(root, "team", "apply")).code).toBe(0);
    expect((await doctor(root)).lines).toContain("ok  .claude/CLAUDE.md imports AGENTS.md");
  });

  it("says it left a CLAUDE.md symlink alone, without a problem", async () => {
    const root = await lumenRepo();
    await symlink("AGENTS.md", join(root, "CLAUDE.md"));
    const { code, lines } = await doctor(root);
    expect(lines).toContain("Left CLAUDE.md alone: it was not written by upstairs.");
    expect(code).toBe(0);
  });

  it("reports a CLAUDE.local.md without a CLAUDE.md, until the founder adds the line", async () => {
    const root = await lumenRepo();
    await writeFile(join(root, "CLAUDE.local.md"), "# My notes\n");
    const { code, lines } = await doctor(root);
    expect(code).toBe(1);
    expect(problems(lines)[0]).toBe(
      "Ask the founder to add the line @AGENTS.md to the top of CLAUDE.local.md: it stops Claude Code from reading AGENTS.md.",
    );
    // team apply never writes CLAUDE.local.md, so the problem stays.
    expect((await cli(root, "team", "apply")).code).toBe(0);
    expect(await readFile(join(root, "CLAUDE.local.md"), "utf8")).toBe("# My notes\n");
    expect((await doctor(root)).code).toBe(1);

    await writeFile(join(root, "CLAUDE.local.md"), "@AGENTS.md\n\n# My notes\n");
    const fixed = await doctor(root);
    expect(fixed.code).toBe(0);
    expect(fixed.lines).toContain("ok  CLAUDE.local.md imports AGENTS.md");

    // With a CLAUDE.md that imports AGENTS.md, CLAUDE.local.md needs nothing.
    await writeFile(join(root, "CLAUDE.local.md"), "# My notes\n");
    await writeFile(join(root, "CLAUDE.md"), "@AGENTS.md\n");
    expect((await doctor(root)).code).toBe(0);
  });

  it("says it left a CLAUDE.local.md folder or symlink alone, without a problem", async () => {
    const root = await lumenRepo();
    await mkdir(join(root, "CLAUDE.local.md"));
    await writeFile(join(root, "CLAUDE.local.md/notes.md"), "@AGENTS.md\n");
    const folder = await doctor(root);
    expect(folder.lines).toContain("Left CLAUDE.local.md alone: it was not written by upstairs.");
    expect(folder.lines).not.toContain("ok  CLAUDE.local.md imports AGENTS.md");
    expect(folder.code).toBe(0);

    await rm(join(root, "CLAUDE.local.md"), { recursive: true });
    await writeFile(join(root, "notes.md"), "# My notes\n");
    await symlink("notes.md", join(root, "CLAUDE.local.md"));
    const link = await doctor(root);
    expect(link.lines).toContain("Left CLAUDE.local.md alone: it was not written by upstairs.");
    expect(link.code).toBe(0);
  });

  it("reports the skills in .claude/skills as it does in .agents/skills", async () => {
    const root = await lumenRepo();
    await rm(join(root, ".claude/skills/writing-rules"), { recursive: true });
    await mkdir(join(root, ".claude/skills/upstairs-interview/notes"), { recursive: true });
    await rm(join(root, ".claude/skills/upstairs-interview/SKILL.md"));
    await rm(join(root, ".claude/skills/upstairs-interview/.upstairs"));
    await rm(join(root, ".claude/skills/seo-brief"), { recursive: true });
    await mkdir(join(root, ".claude/skills/seo-brief"));
    await writeFile(join(root, ".claude/skills/seo-brief/SKILL.md"), "# Our own brief\n");
    const { code, lines } = await doctor(root);
    expect(problems(lines)).toEqual([
      "Ask the founder to remove `.claude/skills/upstairs-interview`. It has no SKILL.md and upstairs did not write it. Then run npx upstairs team apply.",
      "The writing-rules skill is not installed in .claude/skills. Run npx upstairs team apply.",
      "Left .claude/skills/seo-brief alone: it was not written by upstairs.",
    ]);
    expect(lines.at(-1)).toBe(many(2));
    expect(code).toBe(1);
  });

  it("reports a symlinked .claude once, not once per skill", async () => {
    const root = await lumenRepo();
    const outside = await track(tempDir());
    await rm(join(root, ".claude"), { recursive: true });
    await symlink(outside, join(root, ".claude"));
    const { code, lines } = await doctor(root);
    expect(lines).toEqual([
      "ok  Node 24.0.0",
      `ok  ${copy.doctor.version(CLI_VERSION)}`,
      `ok  Project root ${root}`,
      `ok  ${copy.doctor.format(1)}`,
      "ok  The files in upstairs/",
      `ok  ${copy.doctor.topics(["brand-voice", "brand-avoid", "brand-visual", "quality", "lessons"])}`,
      "ok  AGENTS.md",
      "Left .claude alone: it was not written by upstairs.",
      "ok  .agents/skills/upstairs-interview",
      "`.claude` is a link, so upstairs cannot install skills there. Show this line to the founder.",
      "ok  .agents/skills/upstairs-team-builder",
      "ok  .agents/skills/writing-rules",
      "ok  .agents/skills/seo-brief",
      "ok  .agents/skills/article-writing",
      ONE,
    ]);
    expect(code).toBe(1);
    // No line asks to remove a folder that is not there.
    expect(lines.some((l) => l.includes("remove"))).toBe(false);
  });

  it("reports a symlinked .agents/skills once, and a skill folder link or a file by its path", async () => {
    const root = await lumenRepo();
    const outside = await track(tempDir());
    await rm(join(root, ".agents/skills"), { recursive: true });
    await symlink(outside, join(root, ".agents/skills"));
    await rm(join(root, ".claude/skills/writing-rules"), { recursive: true });
    await writeFile(join(root, ".claude/skills/writing-rules"), "a file\n");
    await rm(join(root, ".claude/skills/upstairs-interview"), { recursive: true });
    await symlink(outside, join(root, ".claude/skills/upstairs-interview"));
    const { code, lines } = await doctor(root);
    expect(problems(lines)).toEqual([
      "`.agents/skills` is a link, so upstairs cannot install skills there. Show this line to the founder.",
      "`.claude/skills/upstairs-interview` is a link, so upstairs cannot install skills there. Show this line to the founder.",
      "`.claude/skills/writing-rules` is not a folder, so upstairs cannot install skills there. Show this line to the founder.",
    ]);
    expect(lines).toContain("ok  .claude/skills/upstairs-team-builder");
    expect(lines.at(-1)).toBe(many(3));
    expect(code).toBe(1);
  });

  it("checks no subagent when the project does not use Claude Code", async () => {
    const root = await lumenRepo({ claude: false });
    const { code, lines } = await doctor(root);
    expect(code).toBe(0);
    expect(lines.some((l) => l.includes(".claude"))).toBe(false);
  });

  it("works from a folder inside the project", async () => {
    const root = await lumenRepo();
    await mkdir(join(root, "src"));
    for (const cwd of [join(root, "src"), join(root, "upstairs")]) {
      const { code, lines } = await doctor(cwd);
      expect(code).toBe(0);
      expect(lines).toContain(`ok  Project root ${root}`);
    }
  });

  it("reports the generated files after a plan edit without apply", async () => {
    const root = await lumenRepo();
    await edit(root, "upstairs/plan.md", "Publish three onboarding", "Draft three onboarding");
    const { code, lines } = await doctor(root);
    expect(code).toBe(1);
    expect(problems(lines)).toEqual([STALE("AGENTS.md"), STALE(".claude/agents/juno.md")]);
    expect(lines.at(-1)).toBe(many(2));

    expect((await cli(root, "team", "apply")).code).toBe(0);
    expect((await doctor(root)).code).toBe(0);
  });

  it("reports a broken agent file with its path and checks no generated file", async () => {
    const root = await lumenRepo();
    await edit(root, "upstairs/agents/juno.md", "room: growth", "room: sales");
    const { code, lines } = await doctor(root);
    expect(code).toBe(1);
    const found = problems(lines);
    expect(found[0]).toMatch(
      /^upstairs\/agents\/juno\.md: room: .+\. Edit upstairs\/agents\/juno\.md to fix it\.$/,
    );
    expect(found.slice(1)).toEqual([NOT_CHECKED]);
    expect(lines).not.toContain("ok  The files in upstairs/");
    expect(lines.at(-1)).toBe(ONE);
  });

  it("tells how to fix a plan item whose agent has no file", async () => {
    const root = await lumenRepo();
    await unlink(join(root, "upstairs/agents/juno.md"));
    const { code, lines } = await doctor(root);
    expect(code).toBe(1);
    const at = lines.indexOf("upstairs/plan.md: P1: agent juno has no file in upstairs/agents.");
    expect(at).toBeGreaterThan(-1);
    expect(lines[at + 1]).toBe(BUILDER_FIX);
    // Generate does not refuse a cross-file issue, so the generated files are checked too.
    expect(lines).toContain(STALE("AGENTS.md"));
    expect(lines).toContain(
      ".claude/agents/juno.md belongs to no agent on the team. Run npx upstairs team apply to delete it.",
    );
  });

  it("names the accept command when the agent is a proposal", async () => {
    const root = await lumenRepo();
    await mkdir(join(root, "upstairs/proposal"));
    await cp(join(root, "upstairs/agents/juno.md"), join(root, "upstairs/proposal/juno.md"));
    await unlink(join(root, "upstairs/agents/juno.md"));
    const { code, lines } = await doctor(root);
    expect(code).toBe(1);
    const at = lines.indexOf("upstairs/plan.md: P1: agent juno has no file in upstairs/agents.");
    expect(at).toBeGreaterThan(-1);
    expect(lines[at + 1]).toBe(ACCEPT_FIX);
  });

  it("reports a desk card whose plan item is gone", async () => {
    const root = await lumenRepo();
    await edit(root, "upstairs/desk.md", "plan_item: P1", "plan_item: P9");
    const { code, lines } = await doctor(root);
    expect(code).toBe(1);
    expect(problems(lines)[0]).toBe(
      "upstairs/desk.md: G07: plan item P9 is not in plan.md. Edit upstairs/desk.md to fix it.",
    );
  });

  it("finds no problem in a done card after a change of week", async () => {
    const root = await lumenRepo();
    const before = await doctor(root);
    await edit(root, "upstairs/desk.md", "plan_item: P1", "plan_item: P9");
    await edit(root, "upstairs/desk.md", "status: open", "status: done");
    const { code, lines } = await doctor(root);
    expect(problems(lines)).toEqual(problems(before.lines));
    expect(code).toBe(before.code);
  });

  it("names a list entry in plain words, not as tools.0", async () => {
    const root = await lumenRepo();
    await edit(root, "upstairs/company.md", "  - github", "  - 5");
    const { code, lines } = await doctor(root);
    expect(code).toBe(1);
    expect(problems(lines)[0]).toMatch(
      /^upstairs\/company\.md: entry [0-9]+ in tools: .* Edit upstairs\/company\.md to fix it\.$/,
    );
    expect(problems(lines).join("\n")).not.toMatch(/tools\.[0-9]/);
  });

  it("reads a field's path from its end", () => {
    expect(plainIssue("tools.0: Invalid input")).toBe("entry 1 in tools: Invalid input");
    expect(plainIssue("connections.0.name: Required")).toBe(
      "name in entry 1 in connections: Required",
    );
    expect(plainIssue("metric.key: Required")).toBe("key in metric: Required");
    expect(plainIssue("notes: Required")).toBe("notes: Required");
    expect(plainIssue("unknown key voice")).toBe("unknown key voice");
    expect(plainIssue("file is missing")).toBe("file is missing");
  });

  it("warns about a schedule the cloud cannot read, and keeps the exit code", async () => {
    const root = await lumenRepo();
    await edit(
      root,
      "upstairs/agents/juno.md",
      "schedule: weekdays 09:00",
      "schedule: every morning",
    );
    const { code, lines } = await doctor(root);
    const warn = lines.filter((l) => l.includes("will not run in the cloud"));
    expect(warn).toEqual([
      'juno will not run in the cloud: upstairs/agents/juno.md has the schedule "every morning", which upstairs cannot read. Write it like "weekdays 09:00" or "mon,wed 09:00, 14:00" in upstairs/agents/juno.md.',
    ]);
    expect(code).toBe(0);
    expect(lines.at(-1)).toBe(PASSED);
  });

  it("prints one fix line for each field over the database's bounds", async () => {
    const root = await lumenRepo();
    // 1,001 emoji: 2,002 in JavaScript's .length, 1,001 characters to the database.
    await edit(
      root,
      "upstairs/memory/customers.md",
      "title: Customers",
      `title: ${"😀".repeat(1001)}`,
    );
    await edit(root, "upstairs/company.md", "  - github", '  - "git\\nhub"');
    await edit(root, "upstairs/company.md", "Lumen sells", "Lumen\u0000 sells");
    await edit(root, "upstairs/agents/juno.md", "schedule: weekdays 09:00", "schedule: ''");
    await edit(root, "upstairs/decisions.md", "## D1 ·", "## D2147483648 ·");
    const { code, lines } = await doctor(root);
    expect(code).toBe(1);
    expect(problems(lines)).toEqual([
      "upstairs/company.md: entry 1 in tools has a line break, and sync stores it on one line. Put entry 1 in tools on one line in upstairs/company.md.",
      "upstairs/company.md: notes holds the character U+0000, which sync cannot store. Delete that character from notes in upstairs/company.md.",
      "upstairs/agents/juno.md: schedule is empty, and sync needs at least 1 character. Fill in schedule in upstairs/agents/juno.md, or remove it.",
      "upstairs/memory/customers.md: title has 1,001 characters, and sync stores at most 1,000. Shorten title in upstairs/memory/customers.md.",
      "upstairs/decisions.md: D2147483648 has a number above 2,147,483,647, the most sync stores. Give it a smaller number in upstairs/decisions.md.",
    ]);
    expect(lines.at(-1)).toBe(many(5));
  });

  it("finds only the stale AGENTS.md right after the interview", async () => {
    const root = await track(tempRepo());
    await mkdir(join(root, ".claude"));
    expect((await cli(root, "init")).code).toBe(0);
    await cp(join(LUMEN, "company.md"), join(root, "upstairs/company.md"));
    const plan = await readFile(join(LUMEN, "plan.md"), "utf8");
    await writeFile(join(root, "upstairs/plan.md"), plan.replace("    agent: juno\n", ""));
    const { code, lines } = await doctor(root);
    expect(code).toBe(1);
    expect(problems(lines)).toEqual([STALE("AGENTS.md")]);
    expect(lines.at(-1)).toBe(ONE);
  });

  it("notes a write lock left from a server that stopped, without a problem", async () => {
    const root = await lumenRepo();
    const now = new Date("2026-11-11T09:00:00Z");
    const lock = join(root, "upstairs/.upstairs-lock");
    await writeFile(lock, '{"pid":1}\n');
    const old = new Date(now.getTime() - 20_000);
    await utimes(lock, old, old);
    const { code, lines } = await doctor(root, { now });
    expect(problems(lines)).toEqual([
      "upstairs/.upstairs-lock is left from an Upstairs server that stopped. The next write replaces it, and you can delete it.",
    ]);
    expect(lines.indexOf(problems(lines)[0] ?? "")).toBe(
      lines.indexOf("ok  The files in upstairs/") + 1,
    );
    expect(lines.at(-1)).toBe(PASSED);
    expect(code).toBe(0);
    // doctor writes nothing, not even to remove the lock.
    expect(await readFile(lock, "utf8")).toBe('{"pid":1}\n');
  });

  it("says nothing about a write lock a server holds now", async () => {
    const root = await lumenRepo();
    const now = new Date("2026-11-11T09:00:00Z");
    const lock = join(root, "upstairs/.upstairs-lock");
    await writeFile(lock, '{"pid":1}\n');
    // At the limit a lock still counts as held, as in the store.
    for (const age of [0, 10_000]) {
      const at = new Date(now.getTime() - age);
      await utimes(lock, at, at);
      const { code, lines } = await doctor(root, { now });
      expect(problems(lines), String(age)).toEqual([]);
      expect(code).toBe(0);
    }
  });

  it("notes a stale write lock also when the files have issues", async () => {
    const root = await lumenRepo();
    const now = new Date("2026-11-11T09:00:00Z");
    await edit(root, "upstairs/plan.md", "week_start: 2026-11-09", "week_start: someday");
    const lock = join(root, "upstairs/.upstairs-lock");
    await writeFile(lock, "");
    const old = new Date(now.getTime() - 60_000);
    await utimes(lock, old, old);
    const { code, lines } = await doctor(root, { now });
    expect(lines).toContain(
      "upstairs/.upstairs-lock is left from an Upstairs server that stopped. The next write replaces it, and you can delete it.",
    );
    expect(code).toBe(1);
  });

  it("asks for the interview right after init", async () => {
    const root = await track(tempRepo());
    expect((await cli(root, "init")).code).toBe(0);
    const { code, lines } = await doctor(root);
    expect(code).toBe(1);
    expect(problems(lines)).toEqual([
      "No company yet. Ask your coding agent to run the upstairs-interview skill.",
    ]);
    expect(lines).toContain("ok  AGENTS.md");
    expect(lines).toContain("ok  .agents/skills/upstairs-interview");
  });

  it("asks for the interview when plan.md is missing", async () => {
    const root = await lumenRepo();
    await unlink(join(root, "upstairs/plan.md"));
    const { code, lines } = await doctor(root);
    expect(code).toBe(1);
    expect(problems(lines)[0]).toBe(
      "upstairs/plan.md is missing. Ask your coding agent to run the upstairs-interview skill.",
    );
  });

  it("reports an old Node", async () => {
    const root = await lumenRepo();
    const old = (version: string): string =>
      `upstairs needs Node 20.15 to 20.x, or 22.2 and later, and this is Node ${version}. Install Node 22.2 or newer, then run npx upstairs doctor again.`;
    const { code, lines } = await doctor(root, { nodeVersion: "18.19.0" });
    expect(code).toBe(1);
    expect(lines[0]).toBe(old("18.19.0"));
    // engines in package.json is ^20.15.0 || >=22.2.0: where zlib.crc32 is.
    for (const version of ["20.14.0", "21.7.0", "22.0.0", "22.1.0"]) {
      const result = await doctor(root, { nodeVersion: version });
      expect(result.lines[0], version).toBe(old(version));
      expect(result.code, version).toBe(1);
    }
    for (const version of ["20.15.0", "20.19.2", "22.2.0", "22.12.0", "23.0.0", "24.0.0"]) {
      expect((await doctor(root, { nodeVersion: version })).lines[0]).toBe(`ok  Node ${version}`);
    }
  });

  it("reports a project with no root", async () => {
    const dir = await track(tempDir());
    const { code, lines } = await doctor(dir);
    expect(code).toBe(1);
    expect(lines).toEqual([
      "ok  Node 24.0.0",
      `ok  ${copy.doctor.version(CLI_VERSION)}`,
      `upstairs found no project root in ${dir} or a folder above it. Run npx upstairs init in your project's root folder.`,
      ONE,
    ]);
  });

  it("reports a project with no upstairs folder", async () => {
    const root = await track(tempRepo());
    const { code, lines } = await doctor(root);
    expect(code).toBe(1);
    expect(lines).toEqual([
      "ok  Node 24.0.0",
      `ok  ${copy.doctor.version(CLI_VERSION)}`,
      `ok  Project root ${root}`,
      `${root} has no upstairs folder. Run npx upstairs init first.`,
      ONE,
    ]);
  });

  it("reports an upstairs folder that is a symlink or holds a file for agents", async () => {
    const root = await track(tempRepo());
    const real = await track(tempDir());
    await cp(LUMEN, join(real, "upstairs"), { recursive: true });
    await symlink(join(real, "upstairs"), join(root, "upstairs"));
    const linked = await doctor(root);
    expect(linked.code).toBe(1);
    expect(problems(linked.lines)).toEqual([
      "upstairs is a file or a symlink, so upstairs cannot read the company. Make it a folder, then run npx upstairs doctor again.",
    ]);

    const other = await lumenRepo();
    await rm(join(other, "upstairs/agents"), { recursive: true });
    await writeFile(join(other, "upstairs/agents"), "not a folder\n");
    const file = await doctor(other);
    expect(file.code).toBe(1);
    expect(problems(file.lines)).toEqual([
      "upstairs/agents is a file or a symlink, so upstairs cannot read the company. Make it a folder, then run npx upstairs doctor again.",
    ]);
  });

  it("reports a missing or sectionless AGENTS.md and a broken section", async () => {
    const root = await lumenRepo();
    await unlink(join(root, "AGENTS.md"));
    expect(problems((await doctor(root)).lines)[0]).toBe(
      "AGENTS.md is missing. Run npx upstairs team apply.",
    );
    await writeFile(join(root, "AGENTS.md"), "# Our agents\n");
    expect(problems((await doctor(root)).lines)[0]).toBe(
      "AGENTS.md has no upstairs section. Run npx upstairs team apply.",
    );
    await writeFile(join(root, "AGENTS.md"), "# Our agents\n\n<!-- upstairs:begin -->\n");
    const broken = await doctor(root);
    expect(broken.code).toBe(1);
    expect(problems(broken.lines)[0]).toBe(copy.brokenSection);
  });

  it("keeps the founder's own text in AGENTS.md", async () => {
    const root = await lumenRepo();
    const path = join(root, "AGENTS.md");
    const section = await readFile(path, "utf8");
    await writeFile(
      path,
      `# Our agents\n\n\`\`\`\n<!-- upstairs:begin -->\n\`\`\`\n\n${section}\nMore of our own text.\n`,
    );
    expect((await doctor(root)).code).toBe(0);
  });

  it("reports a symlinked AGENTS.md or a folder at that path", async () => {
    const root = await lumenRepo();
    await writeFile(join(root, "CLAUDE.md"), "# Ours\n");
    await unlink(join(root, "AGENTS.md"));
    await symlink("CLAUDE.md", join(root, "AGENTS.md"));
    const linked = await doctor(root);
    expect(problems(linked.lines)[0]).toBe(
      "AGENTS.md is a link, so upstairs cannot write its section there. Show this line to the founder.",
    );
    expect(linked.lines.at(-1)).toBe(ONE);
    expect(linked.code).toBe(1);

    await unlink(join(root, "AGENTS.md"));
    await mkdir(join(root, "AGENTS.md"));
    const folder = await doctor(root);
    expect(problems(folder.lines)[0]).toBe(
      "AGENTS.md is a folder, so upstairs cannot write its section there. Show this line to the founder.",
    );
    expect(folder.code).toBe(1);
  });

  it("reports a missing subagent and leaves the founder's own subagent alone", async () => {
    const root = await lumenRepo();
    const path = join(root, ".claude/agents/juno.md");
    await unlink(path);
    expect(problems((await doctor(root)).lines)[0]).toBe(
      ".claude/agents/juno.md is missing. Run npx upstairs team apply.",
    );
    await writeFile(path, "---\nname: juno\ndescription: Our own Juno\n---\nWe wrote this.\n");
    const { code, lines } = await doctor(root);
    expect(lines).toContain("Left .claude/agents/juno.md alone: it was not written by upstairs.");
    expect(code).toBe(0);
  });

  it("reports a skill upstairs ships that is not installed", async () => {
    const root = await lumenRepo();
    await rm(join(root, ".agents/skills/writing-rules"), { recursive: true });
    const { code, lines } = await doctor(root);
    expect(code).toBe(1);
    expect(problems(lines)[0]).toBe(
      "The writing-rules skill is not installed in .agents/skills. Run npx upstairs team apply.",
    );
    expect((await cli(root, "team", "apply")).code).toBe(0);
    expect((await doctor(root)).code).toBe(0);
  });

  it("counts a skill folder upstairs did not write as installed and says it left it alone", async () => {
    const root = await lumenRepo();
    await listUnshipped(root);
    await unlink(join(root, ".agents/skills/writing-rules/.upstairs"));
    await mkdir(join(root, `.agents/skills/${UNSHIPPED}`));
    await writeFile(join(root, `.agents/skills/${UNSHIPPED}/SKILL.md`), "# Our own skill\n");
    const { code, lines } = await doctor(root);
    expect(lines).toContain(
      "Left .agents/skills/writing-rules alone: it was not written by upstairs.",
    );
    expect(lines).toContain(
      `Left .agents/skills/${UNSHIPPED} alone: it was not written by upstairs.`,
    );
    expect(lines).not.toContain(NOT_SHIPPED(UNSHIPPED));
    expect(code).toBe(0);
  });

  it("reports a skill folder without SKILL.md that upstairs did not write", async () => {
    const root = await lumenRepo();
    await rm(join(root, ".agents/skills/writing-rules"), { recursive: true });
    await mkdir(join(root, ".agents/skills/writing-rules"));
    await writeFile(join(root, ".agents/skills/writing-rules/notes.md"), "Ours\n");
    await rm(join(root, ".agents/skills/seo-brief"), { recursive: true });
    await mkdir(join(root, ".agents/skills/seo-brief"));
    const { code, lines } = await doctor(root);
    expect(problems(lines)).toEqual([
      "Ask the founder to remove `.agents/skills/writing-rules`. It has no SKILL.md and upstairs did not write it. Then run npx upstairs team apply.",
      "Ask the founder to remove `.agents/skills/seo-brief`. It has no SKILL.md and upstairs did not write it. Then run npx upstairs team apply.",
    ]);
    expect(lines.at(-1)).toBe(many(2));
    expect(code).toBe(1);
  });

  it("ignores upstairs/README.md, the proposals and the skill sidecars", async () => {
    const root = await lumenRepo();
    await writeFile(join(root, "upstairs/README.md"), "Anything the founder writes.\n");
    await mkdir(join(root, "upstairs/proposal"));
    await writeFile(join(root, "upstairs/proposal/notes.txt"), "Not an agent\n");
    expect((await doctor(root)).code).toBe(0);
  });

  it("writes nothing", async () => {
    const root = await lumenRepo();
    await edit(root, "upstairs/plan.md", "Publish three onboarding", "Draft three onboarding");
    await unlink(join(root, ".claude/agents/juno.md"));
    const before = await snapshotTree(root);
    expect((await doctor(root)).code).toBe(1);
    expect(await snapshotTree(root)).toEqual(before);
  });

  it("prints every command as npx upstairs", async () => {
    const root = await lumenRepo();
    await edit(root, "upstairs/plan.md", "Publish three onboarding", "Draft three onboarding");
    await unlink(join(root, "upstairs/agents/juno.md"));
    const { lines } = await doctor(root);
    for (const line of lines) {
      expect(line).not.toMatch(/(?<!npx )\bupstairs (init|team|status|doctor|sync|mcp)\b/);
      expect(line).not.toContain("—");
    }
  });

  it("refuses an argument and prints its usage for --help", async () => {
    const root = await lumenRepo();
    const { code, io } = await doctor(root, { args: ["--fix"] });
    expect(code).toBe(2);
    expect(io.stderr[0]).toBe('upstairs has no option "--fix".');
    const help = await doctor(root, { args: ["-h"] });
    expect(help.code).toBe(0);
    expect(help.io.stdout).toEqual(["Usage: npx upstairs doctor"]);
  });
});

describe("upstairs doctor on imported skills (P9)", () => {
  const FIXTURES = join(import.meta.dirname, "../../core/test/fixtures/skill-check");
  const RECORD = ".upstairs-import.json";
  const CHANGED = (name: string): string =>
    `The skill ${name} changed since its check. To check it again, import its original folder with npx upstairs skills import <folder>. npx upstairs skills check .agents/skills/${name} shows what the check finds in it now.`;

  /** Imports the good fixture `name`, copied without its EXPECT file, into `root`. */
  async function importGood(root: string, name: string, ...args: string[]): Promise<void> {
    const base = await track(tempDir());
    await cp(join(FIXTURES, "good", name), join(base, name), {
      recursive: true,
      filter: (source) => !source.endsWith("/EXPECT"),
    });
    expect((await cli(root, "skills", "import", join(base, name), ...args)).code).toBe(0);
  }

  it("reports an imported skill that is unchanged as ok", async () => {
    const root = await lumenRepo();
    await importGood(root, "with-template");
    const { code, lines } = await doctor(root);
    expect(lines).toContain(`ok  ${copy.doctor.importedSkill("with-template")}`);
    expect(problems(lines)).toEqual([]);
    expect(code).toBe(0);
  });

  it("reports an imported skill edited after its import, with the hint", async () => {
    const root = await lumenRepo();
    await importGood(root, "with-template");
    await importGood(root, "plain-writing");
    await writeFile(join(root, ".agents/skills/with-template/assets/template.md"), "changed\n");
    const { code, lines } = await doctor(root);
    expect(problems(lines)).toEqual([CHANGED("with-template")]);
    expect(lines).toContain(`ok  ${copy.doctor.importedSkill("plain-writing")}`);
    expect(code).toBe(1);
  });

  it("reports an imported skill with images as ok, and as changed once an image changed", async () => {
    const root = await lumenRepo();
    await importGood(root, "with-images", "--accept");
    const first = await doctor(root);
    expect(first.lines).toContain(`ok  ${copy.doctor.importedSkill("with-images")}`);
    expect(problems(first.lines)).toEqual([]);
    // The same size, other bytes: only the hash in the record tells.
    const logo = join(root, ".agents/skills/with-images/assets/logo.webp");
    const bytes = await readFile(logo);
    bytes[bytes.length - 1] = (bytes[bytes.length - 1] ?? 0) ^ 0xff;
    await writeFile(logo, bytes);
    expect(problems((await doctor(root)).lines)).toEqual([CHANGED("with-images")]);
  });

  it("reports an image added to or deleted from an imported skill as changed", async () => {
    const root = await lumenRepo();
    await importGood(root, "with-images", "--accept");
    const folder = join(root, ".agents/skills/with-images");
    await writeFile(join(folder, "assets/extra.png"), Buffer.from([0x89, 0x50]));
    expect(problems((await doctor(root)).lines)).toEqual([CHANGED("with-images")]);
    await rm(join(folder, "assets/extra.png"));
    expect(problems((await doctor(root)).lines)).toEqual([]);
    await rm(join(folder, "assets/logo.webp"));
    expect(problems((await doctor(root)).lines)).toEqual([CHANGED("with-images")]);
  });

  it("reports a record whose image hash differs as changed", async () => {
    const root = await lumenRepo();
    await importGood(root, "with-images", "--accept");
    const path = join(root, ".agents/skills/with-images", RECORD);
    const record = JSON.parse(await readFile(path, "utf8")) as { media: { sha256: string }[] };
    const [font] = record.media;
    if (font !== undefined) font.sha256 = "0".repeat(64);
    await writeFile(path, JSON.stringify(record));
    expect(problems((await doctor(root)).lines)).toEqual([CHANGED("with-images")]);
  });

  it("reports a skill checked under an older version of the rules as changed", async () => {
    const root = await lumenRepo();
    await importGood(root, "plain-writing");
    const path = join(root, ".agents/skills/plain-writing", RECORD);
    const record = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
    await writeFile(path, JSON.stringify({ ...record, checkVersion: 0 }));
    expect(problems((await doctor(root)).lines)).toEqual([CHANGED("plain-writing")]);
  });

  it("reports a file added to an imported skill, and one that is no longer readable", async () => {
    const root = await lumenRepo();
    await importGood(root, "plain-writing");
    await writeFile(join(root, ".agents/skills/plain-writing/extra.md"), "more\n");
    expect(problems((await doctor(root)).lines)).toEqual([CHANGED("plain-writing")]);
    await rm(join(root, ".agents/skills/plain-writing/extra.md"));
    await symlink("/etc", join(root, ".agents/skills/plain-writing/etc"));
    expect(problems((await doctor(root)).lines)).toEqual([CHANGED("plain-writing")]);
  });

  /** The lines of a set-up Lumen repo (Claude Code) once Juno uses the imported plain-writing. */
  const withImport = (root: string, importLine: string): string[] => [
    "ok  Node 24.0.0",
    `ok  ${copy.doctor.version(CLI_VERSION)}`,
    `ok  Project root ${root}`,
    `ok  ${copy.doctor.format(1)}`,
    "ok  The files in upstairs/",
    `ok  ${copy.doctor.topics(["brand-voice", "brand-avoid", "brand-visual", "quality", "lessons"])}`,
    "ok  AGENTS.md",
    "ok  .claude/agents/juno.md",
    "ok  .agents/skills/upstairs-interview",
    "ok  .claude/skills/upstairs-interview",
    "ok  .agents/skills/upstairs-team-builder",
    "ok  .claude/skills/upstairs-team-builder",
    "ok  .agents/skills/writing-rules",
    "ok  .claude/skills/writing-rules",
    "ok  .agents/skills/seo-brief",
    "ok  .claude/skills/seo-brief",
    "ok  .agents/skills/article-writing",
    "ok  .claude/skills/article-writing",
    // The .agents/skills folder of the import has one line, from the import's re-check.
    "ok  .claude/skills/plain-writing",
    importLine,
  ];

  it("passes after an import with --agent, with one line for the imported folder", async () => {
    const root = await lumenRepo();
    await importGood(root, "plain-writing", "--agent", "juno");
    const { code, io, lines } = await doctor(root);
    expect(io.stderr).toEqual([]);
    expect(lines).toEqual([
      ...withImport(root, `ok  ${copy.doctor.importedSkill("plain-writing")}`),
      PASSED,
    ]);
    expect(code).toBe(0);
  });

  it("gives an edited import that an agent lists only the changed line", async () => {
    const root = await lumenRepo();
    await importGood(root, "plain-writing", "--agent", "juno");
    await writeFile(join(root, ".agents/skills/plain-writing/SKILL.md"), "changed\n", {
      flag: "a",
    });
    const { code, lines } = await doctor(root);
    expect(lines).toEqual([...withImport(root, CHANGED("plain-writing")), ONE]);
    expect(code).toBe(1);
  });

  it("reports a record that does not parse", async () => {
    const root = await lumenRepo();
    await importGood(root, "plain-writing");
    await writeFile(join(root, ".agents/skills/plain-writing", RECORD), "{ not json");
    const { code, lines } = await doctor(root);
    expect(problems(lines)).toEqual([copy.doctor.importUnreadable("plain-writing")]);
    expect(code).toBe(1);
  });

  it("counts a skill an agent lists as installed once it is imported", async () => {
    const root = await lumenRepo({ claude: false });
    await listUnshipped(root);
    await importGood(root, "plain-writing", "--agent", "juno");
    const { code, lines } = await doctor(root);
    // Not left alone, and not "not shipped": it is imported on this device.
    expect(lines).toContain(`ok  ${copy.doctor.importedSkill("plain-writing")}`);
    expect(lines).not.toContain("ok  .agents/skills/plain-writing");
    expect(problems(lines)).toEqual([NOT_SHIPPED(UNSHIPPED)]);
    expect(code).toBe(0);
  });
});
