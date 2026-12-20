import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { loadFolder, parseAgent, parseDecisions } from "@upstairs/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { agentsSection, BEGIN, END, MARKER } from "../src/generate.ts";
import { localWeekStart } from "../src/week.ts";
import { signedOutProcess, tempRepo } from "./helpers.ts";

const exec = promisify(execFile);
const repoRoot = join(import.meta.dirname, "../../..");
const cliJs = join(repoRoot, "packages/cli/dist/cli.js");
const LUMEN = join(import.meta.dirname, "../../core/test/fixtures/lumen/upstairs");
const FLOOR_3 = ["builder.md", "content-writer.md", "growth-seo.md", "support.md"];

type Result = { code: number; stdout: string; stderr: string };

/** Runs the built bundle on plain node, never with type stripping. */
async function upstairs(cwd: string, ...args: string[]): Promise<Result> {
  try {
    const { stdout, stderr } = await exec(
      process.execPath,
      ["--no-experimental-strip-types", cliJs, ...args],
      { cwd },
    );
    return { code: 0, stdout, stderr };
  } catch (error) {
    const e = error as { code?: unknown; stdout?: string; stderr?: string };
    return {
      code: typeof e.code === "number" ? e.code : -1,
      stdout: e.stdout ?? "",
      stderr: e.stderr ?? String(error),
    };
  }
}

function expectDone(result: Result, step: string): void {
  expect(result.code, `${step}\n${result.stdout}${result.stderr}`).toBe(0);
}

async function names(dir: string): Promise<string[]> {
  if (!existsSync(dir)) return [];
  return (await readdir(dir)).sort();
}

/** What the interview skill writes: this week's plan, items without an agent yet. */
function interviewPlan(): string {
  return [
    "---",
    `week_start: ${localWeekStart(new Date())}`,
    "quarter_goal: 25 paying customers by the end of the year",
    "items:",
    "  - id: P1",
    "    text: Publish three onboarding articles",
    "    done: false",
    "  - id: P2",
    "    text: Call five trial users",
    "    done: false",
    "---",
    "Keep the week small.",
    "",
  ].join("\n");
}

let repo = "";

let restoreEnv = (): void => undefined;

beforeAll(async () => {
  // The runs below inherit process.env: signed out, so no run syncs with a real Desk.
  restoreEnv = signedOutProcess();
  await exec("pnpm", ["--filter", "upstairs", "build"], { cwd: repoRoot });
  repo = await tempRepo();
}, 120_000);

afterAll(async () => {
  restoreEnv();
  if (repo) await rm(repo, { recursive: true, force: true });
});

describe("the upstairs cli, end to end", () => {
  // Five runs of the bundle and a doctor; the 5 second default is too short on a slow machine.
  it("goes from init to an accepted team", { timeout: 60_000 }, async () => {
    await writeFile(join(repo, "CLAUDE.md"), "# Lumen\n\nThe founder's own notes.\n");

    expectDone(await upstairs(repo, "init"), "init");
    expect(existsSync(join(repo, ".agents/skills/upstairs-interview/SKILL.md"))).toBe(true);
    expect(existsSync(join(repo, ".agents/skills/upstairs-team-builder/SKILL.md"))).toBe(true);

    // The interview skill stands in here: it writes company.md and plan.md.
    await writeFile(
      join(repo, "upstairs/company.md"),
      await readFile(join(LUMEN, "company.md"), "utf8"),
    );
    await writeFile(join(repo, "upstairs/plan.md"), interviewPlan());

    expectDone(await upstairs(repo, "team", "propose"), "team propose");
    expect(await names(join(repo, "upstairs/proposal"))).toEqual(FLOOR_3);
    // Spec 6.2: nothing joins the project before the founder accepts.
    expect(await names(join(repo, "upstairs/agents"))).toEqual([]);
    expect(await names(join(repo, ".claude/agents"))).toEqual([]);

    expectDone(await upstairs(repo, "team", "accept", "--all"), "team accept --all");
    expectDone(await upstairs(repo, "doctor"), "doctor");

    // The four floor 3 agents are on the team, and the proposal is used up.
    expect(await names(join(repo, "upstairs/agents"))).toEqual(FLOOR_3);
    const agentSkills = new Set<string>();
    for (const file of FLOOR_3) {
      const path = `upstairs/agents/${file}`;
      const parsed = parseAgent(await readFile(join(repo, path), "utf8"), path);
      expect(parsed.ok, path).toBe(true);
      if (parsed.ok) {
        expect(parsed.value.role).toBe(parsed.value.slug);
        for (const skill of parsed.value.skills) agentSkills.add(skill);
      }
    }
    // Each floor 3 role brings its tested skills.
    expect([...agentSkills].sort()).toEqual([
      "article-writing",
      "changelog-post",
      "faq-entry",
      "landing-copy",
      "page-audit",
      "pr-description",
      "pr-plan",
      "seo-brief",
      "support-reply",
      "test-first",
      "writing-rules",
    ]);
    expect(await names(join(repo, "upstairs/proposal"))).toEqual([]);

    // One founder decision, written by team accept.
    const decisions = parseDecisions(
      await readFile(join(repo, "upstairs/decisions.md"), "utf8"),
      "upstairs/decisions.md",
    );
    expect(decisions.ok).toBe(true);
    if (decisions.ok) {
      expect(decisions.value).toHaveLength(1);
      expect(decisions.value[0]).toMatchObject({
        origin: "founder",
        source: "upstairs team accept",
      });
    }

    // AGENTS.md carries the team section for the folder as it is now.
    const { folder, issues } = await loadFolder(repo);
    expect(issues).toEqual([]);
    const agentsMd = await readFile(join(repo, "AGENTS.md"), "utf8");
    const begin = agentsMd.indexOf(BEGIN);
    const end = agentsMd.indexOf(END);
    expect(begin).toBeGreaterThanOrEqual(0);
    expect(agentsMd.slice(begin, end + END.length)).toBe(agentsSection(folder));
    for (const file of FLOOR_3) expect(agentsMd).toContain(`upstairs/agents/${file}`);

    // CLAUDE.md marks Claude Code: one subagent per agent, each with the marker.
    expect(await names(join(repo, ".claude/agents"))).toEqual(FLOOR_3);
    for (const file of FLOOR_3) {
      expect(await readFile(join(repo, ".claude/agents", file), "utf8")).toContain(MARKER);
    }
    // Claude Code reads CLAUDE.md, not AGENTS.md, so init added the import on top.
    expect(await readFile(join(repo, "CLAUDE.md"), "utf8")).toBe(
      "@AGENTS.md\n\n# Lumen\n\nThe founder's own notes.\n",
    );

    for (const dir of [".agents/skills", ".claude/skills"]) {
      for (const skill of ["upstairs-interview", "upstairs-team-builder", ...agentSkills]) {
        expect(existsSync(join(repo, dir, skill, "SKILL.md")), `${dir}/${skill}`).toBe(true);
      }
    }
  });
});
