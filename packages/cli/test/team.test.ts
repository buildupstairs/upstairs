import { existsSync } from "node:fs";
import { cp, mkdir, readdir, readFile, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  appendDecision,
  LOCK_FILE,
  parseAgent,
  parseCompany,
  parseDecisions,
  renderDecisions,
  writeFolderFile,
  type Decision,
} from "@upstairs/core";
import { FolderStore } from "@upstairs/core/store";
import { proposeTeam } from "@upstairs/templates";
import { afterEach, describe, expect, it } from "vitest";
import { copy } from "../src/copy.ts";
import { BEGIN, END } from "../src/generate.ts";
import { run } from "../src/main.ts";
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
const FLOOR_3 = ["builder.md", "content-writer.md", "growth-seo.md", "support.md"];
const LEFT_ALONE = "Left .claude/agents/builder.md alone: it was not written by upstairs.";

/** A temp repo with the Lumen `company.md` and `plan.md` only (stage 3). */
async function lumenRepo(opts: { claude?: boolean } = {}): Promise<string> {
  const root = await track(tempRepo());
  await mkdir(join(root, "upstairs"));
  for (const name of ["company.md", "plan.md"]) {
    await cp(join(LUMEN, name), join(root, "upstairs", name));
  }
  if (opts.claude === true) await mkdir(join(root, ".claude"));
  return root;
}

// Local noon, so the decision date is 2026-11-09 in every timezone.
const NOON = new Date(2026, 10, 9, 12);

async function team(root: string, ...args: string[]): Promise<{ code: number; io: TestIo }> {
  const io = makeIo(root, { now: () => NOON });
  const code = await run(["team", ...args], io);
  return { code, io };
}

async function read(root: string, rel: string): Promise<string> {
  return readFile(join(root, rel), "utf8");
}

async function names(root: string, rel: string): Promise<string[]> {
  if (!existsSync(join(root, rel))) return [];
  return (await readdir(join(root, rel))).sort();
}

async function decisions(root: string): Promise<Decision[]> {
  const parsed = parseDecisions(await read(root, "upstairs/decisions.md"), "upstairs/decisions.md");
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
  return parsed.value;
}

async function lumenCompany() {
  const parsed = parseCompany(await readFile(join(LUMEN, "company.md"), "utf8"), "company.md");
  if (!parsed.ok) throw new Error("the Lumen company does not parse");
  return parsed.value;
}

describe("upstairs team propose", () => {
  it("proposes the floor 3 team", async () => {
    const root = await lumenRepo({ claude: true });
    const { code, io } = await team(root, "propose");
    expect(code).toBe(0);

    expect(await names(root, "upstairs/proposal")).toEqual(FLOOR_3);
    for (const agent of proposeTeam(await lumenCompany())) {
      const path = `upstairs/proposal/${agent.slug}.md`;
      const parsed = parseAgent(await read(root, path), path);
      expect(parsed).toEqual({ ok: true, value: agent });
      expect(agent.role).toBe(agent.slug);
    }
    expect(existsSync(join(root, "upstairs/agents"))).toBe(false);
    expect(existsSync(join(root, "AGENTS.md"))).toBe(false);
    expect(existsSync(join(root, ".claude/agents"))).toBe(false);
    expect(existsSync(join(root, ".agents"))).toBe(false);
    expect(existsSync(join(root, "upstairs/decisions.md"))).toBe(false);

    expect(io.stdout.filter((l) => l.startsWith("Proposed "))).toHaveLength(4);
    expect(io.stdout).toContain(
      copy.team.proposed(
        "Head of Growth",
        "Growth and SEO",
        "Audit three pages for one search query each this week and propose the changes, ready for you to make.",
        "upstairs/proposal/growth-seo.md",
      ),
    );
    expect(io.stdout.at(-1)).toBe(copy.team.proposeNext);
    expect(io.stderr).toEqual([]);
  });

  it("keeps an edited proposal", async () => {
    const root = await lumenRepo();
    expect((await team(root, "propose")).code).toBe(0);
    const path = join(root, "upstairs/proposal/builder.md");
    const edited = (await readFile(path, "utf8")).replace(
      /^goal: .*$/m,
      "goal: Ship the invoice export of P1 in two pull requests this week.",
    );
    await writeFile(path, edited);
    const before = await snapshotTree(root);

    const { code, io } = await team(root, "propose");
    expect(code).toBe(0);
    expect(await snapshotTree(root)).toEqual(before);
    expect(await readFile(path, "utf8")).toBe(edited);
    expect(io.stdout).toContain(copy.team.kept("upstairs/proposal/builder.md"));
  });

  it("proposes no agent that is on the team already", async () => {
    const root = await lumenRepo();
    expect((await team(root, "propose")).code).toBe(0);
    expect((await team(root, "accept", "builder")).code).toBe(0);

    const { code, io } = await team(root, "propose");
    expect(code).toBe(0);
    expect(await names(root, "upstairs/proposal")).toEqual(FLOOR_3.slice(1));
    expect(io.stdout).toContain(
      copy.team.onTeam("Head of Engineering", "upstairs/agents/builder.md"),
    );
  });

  it("refuses to propose for a broken company", async () => {
    const root = await lumenRepo();
    const path = join(root, "upstairs/company.md");
    await writeFile(path, (await readFile(path, "utf8")).replace("stage: 3", "stage: 9"));

    const { code, io } = await team(root, "propose");
    expect(code).toBe(1);
    expect(io.stderr[0]).toBe(copy.team.proposeIssues);
    expect(io.stderr.some((l) => l.startsWith("upstairs/company.md: stage"))).toBe(true);
    expect(existsSync(join(root, "upstairs/proposal"))).toBe(false);
  });

  it("refuses to propose without a plan", async () => {
    const root = await lumenRepo();
    await rm(join(root, "upstairs/plan.md"));
    const { code, io } = await team(root, "propose");
    expect(code).toBe(1);
    expect(io.stderr).toContain(copy.issue("upstairs/plan.md", "file is missing"));
    expect(existsSync(join(root, "upstairs/proposal"))).toBe(false);
  });

  it("never writes through a symlinked proposal folder", async () => {
    const root = await lumenRepo();
    const outside = await track(tempDir());
    await symlink(outside, join(root, "upstairs/proposal"));

    const { code, io } = await team(root, "propose");
    expect(code).toBe(1);
    expect(io.stderr).toContain(copy.team.notAFolder("upstairs/proposal"));
    expect(await readdir(outside)).toEqual([]);
  });
});

describe("upstairs team accept", () => {
  it("accepts with the founder decision", async () => {
    const root = await lumenRepo();
    expect((await team(root, "propose")).code).toBe(0);
    const builder = await read(root, "upstairs/proposal/builder.md");
    const support = await read(root, "upstairs/proposal/support.md");

    const { code, io } = await team(root, "accept", "builder", "support");
    expect(code).toBe(0);
    expect(await names(root, "upstairs/agents")).toEqual(["builder.md", "support.md"]);
    expect(await read(root, "upstairs/agents/builder.md")).toBe(builder);
    expect(await read(root, "upstairs/agents/support.md")).toBe(support);
    expect(await names(root, "upstairs/proposal")).toEqual(["content-writer.md", "growth-seo.md"]);

    expect(await decisions(root)).toEqual([
      {
        id: "D1",
        date: "2026-11-09",
        origin: "founder",
        source: "upstairs team accept",
        text: "Accepted Head of Engineering (Builder), Head of Support (Support).",
      },
    ]);

    const agents = await read(root, "AGENTS.md");
    const section = agents.slice(agents.indexOf(BEGIN), agents.indexOf(END));
    expect(section).toContain("- Head of Engineering (Builder): ");
    expect(section).toContain("- Head of Support (Support): ");
    expect(section).not.toContain("Head of Growth");
    expect(section).not.toContain("Head of Content");
    expect(io.stdout).toContain(
      copy.team.moved("upstairs/proposal/builder.md", "upstairs/agents/builder.md"),
    );
    expect(io.stdout).toContain(copy.team.recorded("D1"));
    expect(io.stdout).toContain(copy.team.wrote("AGENTS.md"));
  });

  it("accepts all", async () => {
    const root = await lumenRepo({ claude: true });
    expect((await team(root, "propose")).code).toBe(0);

    const { code } = await team(root, "accept", "--all");
    expect(code).toBe(0);
    expect(await names(root, "upstairs/agents")).toEqual(FLOOR_3);
    expect(await names(root, "upstairs/proposal")).toEqual([]);
    expect(await names(root, ".claude/agents")).toEqual(FLOOR_3);
    const log = await decisions(root);
    expect(log).toHaveLength(1);
    expect(log[0]?.text).toBe(
      "Accepted Head of Engineering (Builder), Head of Content (Content writer), Head of Growth (Growth and SEO), Head of Support (Support).",
    );
  });

  it("names agents by role in the files and keeps the slug as the Claude name", async () => {
    const root = await lumenRepo({ claude: true });
    expect((await team(root, "propose")).code).toBe(0);
    expect((await team(root, "accept", "--all")).code).toBe(0);
    expect(await read(root, ".claude/agents/growth-seo.md")).toMatch(/^---\nname: growth-seo\n/);
    expect(await read(root, "upstairs/agents/growth-seo.md")).toContain("name: Head of Growth");
    expect(await read(root, "AGENTS.md")).toContain("- Head of Growth (Growth and SEO): ");
  });

  it("is idempotent", async () => {
    const root = await lumenRepo({ claude: true });
    expect((await team(root, "propose")).code).toBe(0);
    expect((await team(root, "accept", "--all")).code).toBe(0);
    const before = await snapshotTree(root);

    const { code, io } = await team(root, "accept", "--all");
    expect(code).toBe(0);
    expect(await snapshotTree(root)).toEqual(before);
    expect(await decisions(root)).toHaveLength(1);
    expect(io.stdout).toContain(copy.team.noProposals);
  });

  it("does nothing for an agent that is on the team already", async () => {
    const root = await lumenRepo();
    expect((await team(root, "propose")).code).toBe(0);
    expect((await team(root, "accept", "builder")).code).toBe(0);
    const before = await snapshotTree(root);

    const { code, io } = await team(root, "accept", "builder");
    expect(code).toBe(0);
    expect(await snapshotTree(root)).toEqual(before);
    expect(io.stdout).toContain(
      copy.team.onTeam("Head of Engineering", "upstairs/agents/builder.md"),
    );

    // A mix: the accepted one is left out of the decision.
    expect((await team(root, "accept", "builder", "support")).code).toBe(0);
    expect((await decisions(root)).map((d) => d.text)).toEqual([
      "Accepted Head of Engineering (Builder).",
      "Accepted Head of Support (Support).",
    ]);
  });

  it("refuses an unknown slug", async () => {
    const root = await lumenRepo();
    expect((await team(root, "propose")).code).toBe(0);
    const before = await snapshotTree(root);

    const one = await team(root, "accept", "nova");
    expect(one.code).toBe(1);
    expect(one.io.stderr).toContain(copy.team.noProposal("nova"));

    const mixed = await team(root, "accept", "builder", "nova");
    expect(mixed.code).toBe(1);
    expect(mixed.io.stderr).toContain(copy.team.noProposal("nova"));
    expect(await snapshotTree(root)).toEqual(before);
  });

  it("refuses a broken proposal and moves nothing", async () => {
    const root = await lumenRepo();
    expect((await team(root, "propose")).code).toBe(0);
    const path = join(root, "upstairs/proposal/support.md");
    await writeFile(path, (await readFile(path, "utf8")).replace("room: company", "room: attic"));
    const before = await snapshotTree(root);

    for (const args of [["builder", "support"], ["--all"]]) {
      const { code, io } = await team(root, "accept", ...args);
      expect(code).toBe(1);
      expect(io.stderr[0]).toBe(copy.team.acceptIssues);
      expect(io.stderr.some((l) => l.startsWith("upstairs/proposal/support.md: room"))).toBe(true);
      expect(await snapshotTree(root)).toEqual(before);
    }
  });

  it("refuses a proposal file whose name is not a slug", async () => {
    const root = await lumenRepo();
    expect((await team(root, "propose")).code).toBe(0);
    await cp(join(root, "upstairs/proposal/builder.md"), join(root, "upstairs/proposal/Bram.md"));
    const before = await snapshotTree(root);

    const { code, io } = await team(root, "accept", "--all");
    expect(code).toBe(1);
    expect(io.stderr).toContain(
      copy.issue("upstairs/proposal/Bram.md", "file name must be a slug like growth-seo"),
    );
    expect(await snapshotTree(root)).toEqual(before);
  });

  it("refuses when decisions.md does not parse", async () => {
    const root = await lumenRepo();
    expect((await team(root, "propose")).code).toBe(0);
    await writeFile(join(root, "upstairs/decisions.md"), "Our decisions\n");
    const before = await snapshotTree(root);

    const { code, io } = await team(root, "accept", "builder");
    expect(code).toBe(1);
    expect(io.stderr[0]).toBe(copy.team.acceptIssues);
    expect(io.stderr.some((l) => l.startsWith("upstairs/decisions.md: line 1"))).toBe(true);
    expect(await snapshotTree(root)).toEqual(before);
  });

  it("appends to the decisions the founder has", async () => {
    const root = await lumenRepo();
    await cp(join(LUMEN, "decisions.md"), join(root, "upstairs/decisions.md"));
    const parsed = parseDecisions(await readFile(join(LUMEN, "decisions.md"), "utf8"), "d.md");
    if (!parsed.ok) throw new Error("the Lumen decisions do not parse");
    expect((await team(root, "propose")).code).toBe(0);

    expect((await team(root, "accept", "support")).code).toBe(0);
    const log = await decisions(root);
    expect(log.slice(0, -1)).toEqual(parsed.value);
    expect(log.at(-1)?.id).toBe(`D${parsed.value.length + 1}`);
    expect(log.at(-1)?.origin).toBe("founder");
  });

  it("refuses a proposal for an agent that is on the team", async () => {
    const root = await lumenRepo();
    expect((await team(root, "propose")).code).toBe(0);
    expect((await team(root, "accept", "builder")).code).toBe(0);
    await writeFile(
      join(root, "upstairs/proposal/builder.md"),
      await read(root, "upstairs/agents/builder.md"),
    );
    const before = await snapshotTree(root);

    const { code, io } = await team(root, "accept", "--all");
    expect(code).toBe(1);
    expect(io.stderr).toContain(copy.team.proposedAgain("builder"));
    expect(await snapshotTree(root)).toEqual(before);
  });

  it("never writes through a symlinked agent file", async () => {
    const root = await lumenRepo();
    expect((await team(root, "propose")).code).toBe(0);
    const outside = await track(tempDir());
    await writeFile(join(outside, "target.md"), "founder file\n");
    await mkdir(join(root, "upstairs/agents"));
    await symlink(join(outside, "target.md"), join(root, "upstairs/agents/builder.md"));
    const before = await snapshotTree(root);

    const { code, io } = await team(root, "accept", "builder");
    expect(code).toBe(1);
    expect(io.stderr).toContain(copy.issue("upstairs/agents/builder.md", copy.team.notAFile));
    expect(await snapshotTree(root)).toEqual(before);
    expect(await readFile(join(outside, "target.md"), "utf8")).toBe("founder file\n");
  });

  it("never writes through a symlinked decisions.md", async () => {
    const root = await lumenRepo();
    expect((await team(root, "propose")).code).toBe(0);
    const outside = await track(tempDir());
    await writeFile(join(outside, "decisions.md"), "# Decisions\n");
    await symlink(join(outside, "decisions.md"), join(root, "upstairs/decisions.md"));
    const before = await snapshotTree(root);

    const { code, io } = await team(root, "accept", "builder");
    expect(code).toBe(1);
    expect(io.stderr).toContain(copy.issue("upstairs/decisions.md", copy.team.notAFile));
    expect(await snapshotTree(root)).toEqual(before);
    expect(await readFile(join(outside, "decisions.md"), "utf8")).toBe("# Decisions\n");
  });

  it("reports what generate leaves alone and the skills that are not shipped", async () => {
    const root = await lumenRepo({ claude: true });
    expect((await team(root, "propose")).code).toBe(0);
    const path = join(root, "upstairs/proposal/builder.md");
    await writeFile(
      path,
      (await readFile(path, "utf8")).replace(
        "skills:\n",
        // A name upstairs never ships.
        "skills:\n  - unshipped-skill\n",
      ),
    );
    await mkdir(join(root, ".claude/agents"));
    await writeFile(join(root, ".claude/agents/builder.md"), "My own builder.\n");

    const { code, io } = await team(root, "accept", "builder");
    expect(code).toBe(0);
    expect(io.stderr).toContain(LEFT_ALONE);
    expect(io.stderr).toContain(copy.team.notShipped("unshipped-skill"));
    expect(await read(root, ".claude/agents/builder.md")).toBe("My own builder.\n");
  });

  it("keeps the accepted team when generate refuses afterwards", async () => {
    const root = await lumenRepo();
    expect((await team(root, "propose")).code).toBe(0);
    await writeFile(join(root, "upstairs/desk.md"), "not a desk\n");

    const { code, io } = await team(root, "accept", "builder");
    expect(code).toBe(1);
    expect(await names(root, "upstairs/agents")).toEqual(["builder.md"]);
    expect(await decisions(root)).toHaveLength(1);
    expect(io.stderr).toContain(copy.folderIssues);
    expect(io.stderr.some((l) => l.startsWith("upstairs/desk.md: "))).toBe(true);
    expect(io.stderr.at(-1)).toBe(copy.team.notApplied);
    expect(existsSync(join(root, "AGENTS.md"))).toBe(false);
  });

  it("writes the agents and the decision before it prints a line", async () => {
    const root = await lumenRepo();
    expect((await team(root, "propose")).code).toBe(0);
    expect((await team(root, "accept", "builder")).code).toBe(0);

    // A closed stdout: the first line already fails. builder is on the team,
    // so accept has a line to print before it moves the other three.
    const io = makeIo(root, { now: () => NOON });
    let lines = 0;
    io.out = () => {
      lines += 1;
      throw new Error("stdout is closed");
    };
    const slugs = ["builder", "content-writer", "growth-seo", "support"];
    const code = await run(["team", "accept", ...slugs], io);
    expect(code).toBe(1);
    expect(lines).toBe(1);
    expect(await names(root, "upstairs/agents")).toEqual(FLOOR_3);
    expect(await names(root, "upstairs/proposal")).toEqual([]);
    const log = await decisions(root);
    expect(log.map((d) => d.text)).toEqual([
      "Accepted Head of Engineering (Builder).",
      "Accepted Head of Content (Content writer), Head of Growth (Growth and SEO), Head of Support (Support).",
    ]);
  });
});

describe("upstairs team under the folder's lock (decision 208's precondition)", () => {
  /**
   * Another writer that holds the folder's lock, as `upstairs mcp` does: it reads decisions.md,
   * waits, and writes it back with one decision more. Without the lock, the team command would
   * write in between and lose its decision to that stale write.
   */
  async function heldWrite(root: string): Promise<{ started: Promise<void>; done: Promise<void> }> {
    let started!: () => void;
    const holding = new Promise<void>((resolve) => (started = resolve));
    const done = new FolderStore(root).withLock(async () => {
      const path = join(root, "upstairs/decisions.md");
      const entries = existsSync(path) ? await decisions(root) : [];
      started();
      await new Promise((resolve) => setTimeout(resolve, 150));
      const next = appendDecision(entries, {
        date: "2026-11-09",
        origin: "founder",
        source: "claude-code",
        text: "We write in English.",
      });
      if (!next.ok) throw new Error("the decision does not append");
      await writeFolderFile(root, "decisions.md", renderDecisions(next.value));
    });
    return { started: holding, done };
  }

  it("team accept waits for the lock and reads decisions.md under it", async () => {
    const root = await lumenRepo();
    expect((await team(root, "propose")).code).toBe(0);
    const other = await heldWrite(root);
    await other.started;
    const accepted = await team(root, "accept", "builder");
    await other.done;
    expect(accepted.code).toBe(0);
    expect((await decisions(root)).map((d) => [d.id, d.source])).toEqual([
      ["D1", "claude-code"],
      ["D2", "upstairs team accept"],
    ]);
  });

  it("team remove waits for the lock and reads decisions.md under it", async () => {
    const root = await lumenRepo();
    expect((await team(root, "propose")).code).toBe(0);
    expect((await team(root, "accept", "builder")).code).toBe(0);
    const other = await heldWrite(root);
    await other.started;
    const removed = await team(root, "remove", "builder");
    await other.done;
    expect(removed.code).toBe(0);
    expect((await decisions(root)).map((d) => [d.id, d.source])).toEqual([
      ["D1", "upstairs team accept"],
      ["D2", "claude-code"],
      ["D3", "upstairs team remove"],
    ]);
  });

  it("says so and changes nothing when the lock stays taken", async () => {
    const root = await lumenRepo();
    expect((await team(root, "propose")).code).toBe(0);
    // A fresh lock of another process, which the command does not take over as stale.
    await writeFile(join(root, "upstairs", LOCK_FILE), '{"pid":1,"time":"x","id":"other"}\n');
    const before = await snapshotTree(root);
    const refresh = setInterval(() => {
      const now = new Date();
      void utimes(join(root, "upstairs", LOCK_FILE), now, now).catch(() => undefined);
    }, 1000);
    try {
      const { code, io } = await team(root, "accept", "builder");
      expect(code).toBe(1);
      expect(io.stderr).toEqual([copy.busy]);
    } finally {
      clearInterval(refresh);
    }
    expect(await snapshotTree(root)).toEqual(before);
  }, 20_000);
});

describe("upstairs team remove", () => {
  it("removes an agent", async () => {
    const root = await lumenRepo({ claude: true });
    expect((await team(root, "propose")).code).toBe(0);
    expect((await team(root, "accept", "--all")).code).toBe(0);
    expect(existsSync(join(root, ".claude/agents/support.md"))).toBe(true);

    const { code, io } = await team(root, "remove", "support");
    expect(code).toBe(0);
    expect(await names(root, "upstairs/agents")).toEqual(FLOOR_3.filter((n) => n !== "support.md"));
    expect(existsSync(join(root, ".claude/agents/support.md"))).toBe(false);
    const log = await decisions(root);
    expect(log).toHaveLength(2);
    expect(log[1]).toEqual({
      id: "D2",
      date: "2026-11-09",
      origin: "founder",
      source: "upstairs team remove",
      text: "Removed Head of Support (Support) from the team.",
    });
    expect(await read(root, "AGENTS.md")).not.toContain("Head of Support");
    expect(io.stdout).toContain(copy.team.deleted("upstairs/agents/support.md"));
    expect(io.stdout).toContain(copy.team.deleted(".claude/agents/support.md"));
  });

  it("names the open plan items that still name the removed agent", async () => {
    const root = await lumenRepo();
    const planPath = join(root, "upstairs/plan.md");
    const plan = (await readFile(planPath, "utf8"))
      .replace("agent: juno", "agent: growth-seo")
      .replace("    done: true", "    agent: growth-seo\n    done: true");
    await writeFile(planPath, plan);
    expect((await team(root, "propose")).code).toBe(0);
    expect((await team(root, "accept", "growth-seo", "builder")).code).toBe(0);

    const { code, io } = await team(root, "remove", "growth-seo");
    expect(code).toBe(0);
    expect(io.stdout.at(-1)).toBe(copy.team.planItemLeft("P1", "growth-seo"));
    expect(io.stdout.filter((l) => l.includes("still names"))).toHaveLength(1);
    expect(await readFile(planPath, "utf8")).toBe(plan);

    const other = await team(root, "remove", "builder");
    expect(other.code).toBe(0);
    expect(other.io.stdout.some((l) => l.includes("still names"))).toBe(false);
  });

  it("removes a proposal without a decision", async () => {
    const root = await lumenRepo();
    expect((await team(root, "propose")).code).toBe(0);

    const { code, io } = await team(root, "remove", "growth-seo");
    expect(code).toBe(0);
    expect(await names(root, "upstairs/proposal")).toEqual(
      FLOOR_3.filter((n) => n !== "growth-seo.md"),
    );
    expect(existsSync(join(root, "upstairs/decisions.md"))).toBe(false);
    expect(existsSync(join(root, "AGENTS.md"))).toBe(false);
    expect(io.stdout).toContain(copy.team.deleted("upstairs/proposal/growth-seo.md"));
  });

  it("writes the decision before it prints a line", async () => {
    const root = await lumenRepo({ claude: true });
    expect((await team(root, "propose")).code).toBe(0);
    expect((await team(root, "accept", "--all")).code).toBe(0);

    const io = makeIo(root, { now: () => NOON });
    let lines = 0;
    io.out = () => {
      lines += 1;
      throw new Error("stdout is closed");
    };
    expect(await run(["team", "remove", "support"], io)).toBe(1);
    expect(lines).toBe(1);
    expect(existsSync(join(root, "upstairs/agents/support.md"))).toBe(false);
    expect((await decisions(root)).at(-1)?.text).toBe(
      "Removed Head of Support (Support) from the team.",
    );
  });

  it("removes the proposal first when the agent is on the team too", async () => {
    const root = await lumenRepo();
    expect((await team(root, "propose")).code).toBe(0);
    expect((await team(root, "accept", "builder")).code).toBe(0);
    await writeFile(join(root, "upstairs/proposal/builder.md"), "anything\n");

    const { code, io } = await team(root, "remove", "builder");
    expect(code).toBe(0);
    expect(existsSync(join(root, "upstairs/proposal/builder.md"))).toBe(false);
    expect(existsSync(join(root, "upstairs/agents/builder.md"))).toBe(true);
    expect(await decisions(root)).toHaveLength(1);
    expect(io.stdout).toContain(copy.team.stillOnTeam("builder"));
    // Taking the agent off the team is the founder's decision.
    expect(copy.team.stillOnTeam("builder")).toBe(
      "upstairs/agents/builder.md stays on the team. If the founder wants it off the team, run npx upstairs team remove builder.",
    );
  });

  it("refuses an unknown slug", async () => {
    const root = await lumenRepo();
    expect((await team(root, "propose")).code).toBe(0);
    const before = await snapshotTree(root);
    const { code, io } = await team(root, "remove", "nova");
    expect(code).toBe(1);
    expect(io.stderr).toContain(copy.team.nothingToRemove("nova"));
    expect(await snapshotTree(root)).toEqual(before);
  });

  it("refuses when decisions.md does not parse", async () => {
    const root = await lumenRepo();
    expect((await team(root, "propose")).code).toBe(0);
    expect((await team(root, "accept", "builder")).code).toBe(0);
    await writeFile(join(root, "upstairs/decisions.md"), "Our decisions\n");
    const before = await snapshotTree(root);

    const { code, io } = await team(root, "remove", "builder");
    expect(code).toBe(1);
    expect(io.stderr[0]).toBe(copy.team.removeIssues);
    expect(await snapshotTree(root)).toEqual(before);
  });

  it("removes a broken agent file under its slug", async () => {
    const root = await lumenRepo();
    expect((await team(root, "propose")).code).toBe(0);
    expect((await team(root, "accept", "builder")).code).toBe(0);
    await writeFile(join(root, "upstairs/agents/builder.md"), "broken\n");

    const { code } = await team(root, "remove", "builder");
    expect(code).toBe(0);
    expect(existsSync(join(root, "upstairs/agents/builder.md"))).toBe(false);
    expect((await decisions(root)).at(-1)?.text).toBe("Removed builder from the team.");
  });
});

describe("upstairs team show", () => {
  it("lists the proposals and the team", async () => {
    const root = await lumenRepo();
    expect((await team(root, "propose")).code).toBe(0);
    expect((await team(root, "accept", "builder")).code).toBe(0);

    for (const args of [[], ["show"]]) {
      const { code, io } = await team(root, ...args);
      expect(code).toBe(0);
      expect(io.stdout).toEqual([
        copy.team.proposedHeading,
        copy.team.line(
          "content-writer",
          "Head of Content",
          "Content writer",
          "Draft two pieces this week, ready for you to publish.",
        ),
        copy.team.line(
          "growth-seo",
          "Head of Growth",
          "Growth and SEO",
          "Audit three pages for one search query each this week and propose the changes, ready for you to make.",
        ),
        copy.team.line(
          "support",
          "Head of Support",
          "Support",
          "Prepare an answer within one working day for every customer question you share this week.",
        ),
        "",
        copy.team.teamHeading,
        copy.team.line(
          "builder",
          "Head of Engineering",
          "Builder",
          "Open three small pull requests this week that move the plan forward, ready for you to merge.",
        ),
      ]);
      expect(io.stderr).toEqual([]);
    }
  });

  it("says when there is nothing yet", async () => {
    const root = await lumenRepo();
    const { code, io } = await team(root);
    expect(code).toBe(0);
    expect(io.stdout).toEqual([
      copy.team.proposedHeading,
      copy.team.noneProposed,
      "",
      copy.team.teamHeading,
      copy.team.noneOnTeam,
    ]);
  });

  it("reports a file that does not parse and lists the rest", async () => {
    const root = await lumenRepo();
    expect((await team(root, "propose")).code).toBe(0);
    await writeFile(join(root, "upstairs/proposal/nova.md"), "no frontmatter\n");
    await mkdir(join(root, "upstairs/agents"));
    await writeFile(join(root, "upstairs/agents/otto.md"), "---\nrole: ops-light\n---\n");

    const { code, io } = await team(root, "show");
    expect(code).toBe(1);
    expect(io.stdout.filter((l) => l.startsWith("  "))).toHaveLength(4);
    expect(io.stderr.some((l) => l.startsWith("upstairs/proposal/nova.md: "))).toBe(true);
    expect(io.stderr.some((l) => l.startsWith("upstairs/agents/otto.md: "))).toBe(true);
  });

  it("prints names and goals on one line", async () => {
    const root = await lumenRepo();
    expect((await team(root, "propose")).code).toBe(0);
    const path = join(root, "upstairs/proposal/support.md");
    await writeFile(
      path,
      (await readFile(path, "utf8")).replace(/^goal: .*$/m, 'goal: "Answer\\n  every question"'),
    );
    const { io } = await team(root, "show");
    expect(io.stdout).toContain(
      copy.team.line("support", "Head of Support", "Support", "Answer every question"),
    );
  });

  it("drops control and bidi characters from names, in the output and the decision", async () => {
    const root = await lumenRepo();
    expect((await team(root, "propose")).code).toBe(0);
    const path = join(root, "upstairs/proposal/support.md");
    await writeFile(
      path,
      (await readFile(path, "utf8")).replace(/^name: .*$/m, 'name: "Evil\\e[31mRED\\u202E\\u2066"'),
    );
    const control = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u;
    const shown = await team(root, "show");
    expect(shown.io.stdout).toContain(
      copy.team.line(
        "support",
        "Evil [31mRED",
        "Support",
        "Prepare an answer within one working day for every customer question you share this week.",
      ),
    );
    for (const line of shown.io.stdout) expect(line).not.toMatch(control);

    const accepted = await team(root, "accept", "support");
    expect(accepted.code).toBe(0);
    for (const line of accepted.io.stdout) expect(line).not.toMatch(control);
    expect((await decisions(root))[0]?.text).toBe("Accepted Evil [31mRED (Support).");
  });
});

describe("upstairs team apply", () => {
  it("writes the generated files and says when they are up to date", async () => {
    const root = await lumenRepo({ claude: true });
    expect((await team(root, "propose")).code).toBe(0);
    expect((await team(root, "accept", "builder")).code).toBe(0);
    await rm(join(root, ".claude/agents/builder.md"));

    const first = await team(root, "apply");
    expect(first.code).toBe(0);
    expect(first.io.stdout).toEqual([
      copy.team.wrote(".claude/agents/builder.md"),
      copy.setup.claudeCode,
    ]);

    const second = await team(root, "apply");
    expect(second.code).toBe(0);
    expect(second.io.stdout).toEqual([copy.team.upToDate, copy.setup.claudeCode]);
  });

  it("prints the Codex setup line when Codex is detected; accept prints none (P2c)", async () => {
    const root = await lumenRepo();
    await mkdir(join(root, ".codex"));
    expect((await team(root, "propose")).code).toBe(0);
    const accepted = await team(root, "accept", "builder");
    expect(accepted.code).toBe(0);
    expect(accepted.io.stdout).not.toContain(copy.setup.codex);

    const applied = await team(root, "apply");
    expect(applied.code).toBe(0);
    expect(applied.io.stdout).toEqual([copy.team.upToDate, copy.setup.codex]);
  });

  it("adds the import to CLAUDE.md, says so once, and is up to date after", async () => {
    const root = await lumenRepo();
    expect((await team(root, "propose")).code).toBe(0);
    expect((await team(root, "accept", "builder")).code).toBe(0);
    // The founder writes a CLAUDE.md after the team is set up.
    await writeFile(join(root, "CLAUDE.md"), "# Ours\n");

    const first = await team(root, "apply");
    expect(first.code).toBe(0);
    const added =
      "Added @AGENTS.md to the top of CLAUDE.md so Claude Code reads the upstairs rules.";
    expect(first.io.stdout.filter((l) => l === added)).toHaveLength(1);
    expect(first.io.stdout).not.toContain(copy.team.wrote("CLAUDE.md"));
    expect(await read(root, "CLAUDE.md")).toBe("@AGENTS.md\n\n# Ours\n");

    const second = await team(root, "apply");
    expect(second.io.stdout).toEqual([copy.team.upToDate, copy.setup.claudeCode]);

    // The founder rewrites CLAUDE.md without the line: apply adds it again, and only it.
    await writeFile(join(root, "CLAUDE.md"), "# Ours again\n");
    const third = await team(root, "apply");
    expect(third.io.stdout).toEqual([
      copy.claudeImported("@AGENTS.md", "CLAUDE.md"),
      copy.setup.claudeCode,
    ]);
  });

  it("prints what it left alone", async () => {
    const root = await lumenRepo({ claude: true });
    expect((await team(root, "propose")).code).toBe(0);
    expect((await team(root, "accept", "builder")).code).toBe(0);
    await writeFile(join(root, ".claude/agents/builder.md"), "My own builder.\n");

    const { code, io } = await team(root, "apply");
    expect(code).toBe(0);
    expect(io.stderr).toEqual([LEFT_ALONE]);
  });

  it("prints the issues when upstairs/ has them", async () => {
    const root = await lumenRepo();
    await writeFile(join(root, "upstairs/desk.md"), "not a desk\n");
    const { code, io } = await team(root, "apply");
    expect(code).toBe(1);
    expect(io.stderr[0]).toBe(copy.folderIssues);
    expect(io.stderr.some((l) => l.startsWith("upstairs/desk.md: "))).toBe(true);
  });
});

describe("upstairs team usage", () => {
  it("refuses bad arguments with exit code 2 and writes nothing", async () => {
    const root = await lumenRepo();
    expect((await team(root, "propose")).code).toBe(0);
    const before = await snapshotTree(root);
    const cases: [string[], string][] = [
      [["accept"], copy.team.acceptNeedsSlugs],
      [["accept", "--all", "builder"], copy.team.allOrSlugs],
      [["accept", "Builder"], copy.team.notSlug("Builder")],
      [["accept", "../company"], copy.team.notSlug("../company")],
      // A Windows device name: con.md cannot be written there.
      [["accept", "con"], copy.team.notSlug("con")],
      [["accept", "--force"], copy.unknownOption("--force")],
      [["remove"], copy.team.removeNeedsSlug],
      [["remove", "builder", "support"], copy.team.removeNeedsSlug],
      [["remove", "agents/builder"], copy.team.notSlug("agents/builder")],
      [["remove", "--all"], copy.unknownOption("--all")],
      [["show", "builder"], copy.unexpectedArgument("team show", "builder")],
      [["propose", "--force"], copy.unknownOption("--force")],
      [["apply", "now"], copy.unexpectedArgument("team apply", "now")],
      [["hire"], copy.team.unknownSubcommand("hire")],
    ];
    for (const [args, message] of cases) {
      const { code, io } = await team(root, ...args);
      expect(code, args.join(" ")).toBe(2);
      expect(io.stderr, args.join(" ")).toEqual([message, copy.team.usage]);
    }
    expect(await snapshotTree(root)).toEqual(before);
  });

  it("prints its usage for --help", async () => {
    const root = await track(tempRepo());
    const { code, io } = await team(root, "--help");
    expect(code).toBe(0);
    expect(io.stdout).toEqual([copy.team.usage]);
  });

  it("needs an upstairs folder", async () => {
    const root = await track(tempRepo());
    for (const args of [["show"], ["propose"], ["apply"]]) {
      const { code, io } = await team(root, ...args);
      expect(code).toBe(1);
      expect(io.stderr).toEqual([copy.team.noFolder]);
    }
    expect(await snapshotTree(root)).toEqual({});
  });
});

describe("upstairs team apply with an imported skill (P9)", () => {
  const FIXTURE = join(
    import.meta.dirname,
    "../../core/test/fixtures/skill-check/good/plain-writing",
  );

  /** Imports the plain-writing fixture, without its EXPECT file, with `args`. */
  async function importPlainWriting(root: string, ...args: string[]): Promise<TestIo> {
    const base = await track(tempDir());
    await cp(FIXTURE, join(base, "plain-writing"), {
      recursive: true,
      filter: (source) => !source.endsWith("/EXPECT"),
    });
    const io = makeIo(root, { now: () => NOON });
    expect(await run(["skills", "import", join(base, "plain-writing"), ...args], io)).toBe(0);
    return io;
  }

  it("does not call an imported skill an agent lists not shipped", async () => {
    const root = await lumenRepo({ claude: true });
    expect((await team(root, "propose")).code).toBe(0);
    expect((await team(root, "accept", "builder")).code).toBe(0);
    await importPlainWriting(root);
    const path = join(root, "upstairs/agents/builder.md");
    const text = await readFile(path, "utf8");
    await writeFile(path, text.replace("skills:\n", "skills:\n  - plain-writing\n"));
    expect(await readFile(path, "utf8")).toContain("  - plain-writing\n");
    const { code, io } = await team(root, "apply");
    expect(code).toBe(0);
    expect(io.stdout).toContain(copy.team.wrote(".claude/agents/builder.md"));
    expect(io.stderr).toEqual([]);
    // The imported folders are the import's, untouched by the curated installer.
    expect(existsSync(join(root, ".agents/skills/plain-writing/.upstairs"))).toBe(false);
    // A skill neither shipped nor imported is still reported.
    await writeFile(path, text.replace("skills:\n", "skills:\n  - unshipped-skill\n"));
    expect((await team(root, "apply")).io.stderr).toEqual([
      copy.team.notShipped("unshipped-skill"),
    ]);
  });

  it("an import with --agent writes the subagent file and prints no not-shipped line", async () => {
    const root = await lumenRepo({ claude: true });
    expect((await team(root, "propose")).code).toBe(0);
    expect((await team(root, "accept", "builder")).code).toBe(0);
    const io = await importPlainWriting(root, "--agent", "builder");
    expect(io.stdout).toContain(copy.team.wrote(".claude/agents/builder.md"));
    expect(io.stderr).toEqual([]);
    expect(await read(root, ".claude/agents/builder.md")).toContain(".claude/skills/plain-writing");
    const apply = await team(root, "apply");
    expect(apply.io.stderr).toEqual([]);
    expect(apply.io.stdout).toEqual([copy.team.upToDate, copy.setup.claudeCode]);
  });
});
