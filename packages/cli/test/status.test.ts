import { cp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { run } from "../src/main.ts";
import { makeIo, snapshotTree, tempRepo, type TestIo } from "./helpers.ts";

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
const NO_COMPANY = "No company yet. Ask your coding agent to run the upstairs-interview skill.";
const NO_FOLDER = "This project has no upstairs folder. Run npx upstairs init first.";
const NO_SECTION =
  "AGENTS.md has no upstairs section, so no tool reads this plan. Run npx upstairs team apply.";

/** A temp repo with the whole Lumen company folder in `upstairs/`. */
async function lumenRepo(): Promise<string> {
  const root = await track(tempRepo());
  await cp(LUMEN, join(root, "upstairs"), { recursive: true });
  return root;
}

async function status(cwd: string, opts: { now?: Date; args?: string[] } = {}) {
  const now = opts.now;
  const io: TestIo = makeIo(cwd, now === undefined ? {} : { now: () => now });
  const code = await run(["status", ...(opts.args ?? [])], io);
  return { code, io, out: io.stdout.join("\n") };
}

async function edit(root: string, rel: string, from: string, to: string): Promise<void> {
  const path = join(root, rel);
  const text = await readFile(path, "utf8");
  if (!text.includes(from)) throw new Error(`${rel} has no ${from}`);
  await writeFile(path, text.replace(from, to));
}

describe("upstairs status", () => {
  it("shows the company, the week, the team, the desk and the parked ideas", async () => {
    const root = await lumenRepo();
    const { code, io } = await status(root);
    expect(code).toBe(0);
    expect(io.stderr).toEqual([]);
    expect(io.stdout).toEqual([
      "Lumen, floor 3 · Studio",
      "Week of 2026-11-09",
      "[ ] P1 Publish three onboarding articles",
      "[x] P2 Call five trial users",
      NO_SECTION,
      "",
      "Waiting for your yes",
      "  D1 · 2026-11-02 · interview · Wir starten mit Gründern in Deutschland und halten den Preis bei 24 € im Monat.",
      "  Confirm one with npx upstairs decide D1 --confirm, or take it off with npx upstairs decide D1 --discard.",
      "",
      "Team",
      "  Juno (Growth and SEO): 3 articles live this week targeting onboarding keywords",
      "",
      "Desk: 2 open cards. Newest: G07 · Blog draft is ready",
      "Parked: 1 open idea for your Friday review",
    ]);
  });

  it("works from a folder inside the project", async () => {
    const root = await lumenRepo();
    await mkdir(join(root, "src"));
    for (const cwd of [join(root, "src"), join(root, "upstairs")]) {
      const { code, out } = await status(cwd);
      expect(code).toBe(0);
      expect(out).toContain("Lumen, floor 3 · Studio");
    }
  });

  it("names every floor", async () => {
    const floors = ["Garage", "Coworking", "Studio", "Loft", "Corner office", "Penthouse"];
    const root = await lumenRepo();
    for (const [i, floor] of floors.entries()) {
      const stage = i + 1;
      const path = join(root, "upstairs/company.md");
      const text = await readFile(path, "utf8");
      await writeFile(path, text.replace(/^stage: \d$/m, `stage: ${stage}`));
      const { out } = await status(root);
      expect(out).toContain(`Lumen, floor ${stage} · ${floor}`);
    }
  });

  it("says when the plan is for an earlier week", async () => {
    const root = await lumenRepo();
    const { code, io } = await status(root, { now: new Date("2026-11-17T09:00:00Z") });
    expect(code).toBe(0);
    expect(io.stdout).toContain(
      "This plan is for the week of 2026-11-09. Start a new week with your coding agent.",
    );
    expect(io.stdout).not.toContain("Week of 2026-11-09");
    expect(io.stdout).toContain("[ ] P1 Publish three onboarding articles");
  });

  it("takes the week from the founder's local date", async () => {
    const root = await lumenRepo();
    // Local Monday 00:30: in Brussels that is Sunday 23:30 UTC.
    const monday = await status(root, { now: new Date(2026, 10, 9, 0, 30) });
    expect(monday.io.stdout).toContain("Week of 2026-11-09");
    // Local Monday a week later: the plan is for the week before.
    const next = await status(root, { now: new Date(2026, 10, 16, 0, 30) });
    expect(next.io.stdout).toContain(
      "This plan is for the week of 2026-11-09. Start a new week with your coding agent.",
    );
  });

  it("shows a plan for a later week as the week", async () => {
    const root = await lumenRepo();
    // Local Sunday evening: this week began on 2026-11-02, the plan is for the next one.
    const { code, io } = await status(root, { now: new Date(2026, 10, 8, 17, 0) });
    expect(code).toBe(0);
    expect(io.stdout).toContain("Week of 2026-11-09");
    expect(io.stdout.join("\n")).not.toContain("Start a new week");
  });

  it("counts only open cards and picks the newest by date", async () => {
    const root = await lumenRepo();
    await writeFile(
      join(root, "upstairs/desk.md"),
      [
        "# Desk",
        "",
        "## P12 · 2026-11-06 · decision",
        "status: open",
        "source: guard",
        "",
        "**Pick the first integration**",
        "",
        "## G08 · 2026-11-08 · review",
        "status: done",
        "source: run 2026-11-08",
        "",
        "**An old review**",
        "",
        "## G07 · 2026-11-07 · review",
        "status: open",
        "source: run 2026-11-07",
        "",
        "**Blog draft is ready**",
        "",
        "## C01 · 2026-11-07 · decision",
        "status: open",
        "source: guard",
        "",
        "**Same day, further down**",
        "",
      ].join("\n"),
    );
    const { io } = await status(root);
    expect(io.stdout).toContain("Desk: 3 open cards. Newest: G07 · Blog draft is ready");
  });

  it("says when the desk and the parked list are empty", async () => {
    const root = await lumenRepo();
    await rm(join(root, "upstairs/desk.md"));
    await edit(root, "upstairs/parked.md", "2026-11-04 · open", "2026-11-04 · done");
    const { code, io } = await status(root);
    expect(code).toBe(0);
    expect(io.stdout).toContain("Desk: no open cards");
    expect(io.stdout).toContain("Parked: no open ideas");
  });

  it("uses one card and one idea in the singular, more in the plural", async () => {
    const root = await lumenRepo();
    await edit(
      root,
      "upstairs/desk.md",
      "status: open\nsource: guard",
      "status: done\nsource: guard",
    );
    const parked = join(root, "upstairs/parked.md");
    await writeFile(
      parked,
      `${await readFile(parked, "utf8")}\n## I2 · 2026-11-05 · open\nplan_week: 2026-11-02\nreason: not on this week's plan\n\nA second idea.\n`,
    );
    const { io } = await status(root);
    expect(io.stdout).toContain("Desk: 1 open card. Newest: G07 · Blog draft is ready");
    expect(io.stdout).toContain("Parked: 2 open ideas for your Friday review");
  });

  it("asks for the team builder when no agent is on the team", async () => {
    const root = await lumenRepo();
    await rm(join(root, "upstairs/agents"), { recursive: true });
    await edit(root, "upstairs/plan.md", "    agent: juno\n", "");
    const { code, io } = await status(root);
    expect(code).toBe(0);
    expect(io.stdout).toContain(
      "No agents are on the team yet. Ask your coding agent to run the upstairs-team-builder skill.",
    );
  });

  it("says the plan has no items", async () => {
    const root = await lumenRepo();
    await writeFile(join(root, "upstairs/plan.md"), "---\nweek_start: 2026-11-09\n---\n");
    const { code, io } = await status(root);
    expect(code).toBe(0);
    expect(io.stdout).toContain("The plan has no items yet.");
  });

  it("asks for the interview when there is no company", async () => {
    const root = await track(tempRepo());
    await mkdir(join(root, "upstairs"));
    await writeFile(join(root, "upstairs/README.md"), "Hello\n");
    const { code, io } = await status(root);
    expect(code).toBe(1);
    expect(io.stderr).toEqual([NO_COMPANY]);
    expect(io.stdout).toEqual([]);
  });

  it("asks for init when there is no upstairs folder", async () => {
    const root = await track(tempRepo());
    const { code, io } = await status(root);
    expect(code).toBe(1);
    expect(io.stderr).toEqual([NO_FOLDER]);
    expect(io.stdout).toEqual([]);
  });

  it("refuses an upstairs that is a file", async () => {
    const root = await track(tempRepo());
    await writeFile(join(root, "upstairs"), "not a folder\n");
    const { code, io } = await status(root);
    expect(code).toBe(1);
    expect(io.stderr.join("\n")).toContain("upstairs is a file or a symlink");
    expect(io.stdout).toEqual([]);
  });

  it("prints load issues with their path and still shows what loaded", async () => {
    const root = await lumenRepo();
    await edit(root, "upstairs/agents/juno.md", "room: growth", "room: sales");
    const { code, io } = await status(root);
    expect(code).toBe(1);
    expect(io.stderr.some((l) => l.startsWith("upstairs/agents/juno.md: "))).toBe(true);
    expect(io.stderr.at(-1)).toBe(
      "Some files in upstairs/ have issues, so upstairs shows only what it could read. Run npx upstairs doctor to see how to fix them.",
    );
    expect(io.stdout).toContain("Lumen, floor 3 · Studio");
    expect(io.stdout).toContain("[ ] P1 Publish three onboarding articles");
    expect(io.stdout).toContain("Desk: 2 open cards. Newest: G07 · Blog draft is ready");
  });

  it("shows the rest when company.md is broken", async () => {
    const root = await lumenRepo();
    await edit(root, "upstairs/company.md", "stage: 3", "stage: 9");
    const { code, io } = await status(root);
    expect(code).toBe(1);
    expect(io.stderr.some((l) => l.startsWith("upstairs/company.md: "))).toBe(true);
    expect(io.stdout.some((l) => l.startsWith("Lumen"))).toBe(false);
    expect(io.stdout).toContain("Week of 2026-11-09");
  });

  it("prints founder text on one line without control characters", async () => {
    const root = await lumenRepo();
    await edit(
      root,
      "upstairs/plan.md",
      "text: Publish three onboarding articles",
      'text: "Publish three\\n\\u001b[31monboarding articles"',
    );
    const { io } = await status(root);
    expect(io.stdout).toContain("[ ] P1 Publish three [31monboarding articles");
    expect(io.stdout.join("\n")).not.toContain("\u001b");
  });

  it("names the last sync and the conflict notes it wrote, after a sync only", async () => {
    const root = await lumenRepo();
    // Never synced: no sync line, as for every Free founder.
    expect((await status(root)).out).not.toContain("sync");
    await mkdir(join(root, ".upstairs"));
    const syncFile = {
      version: 1,
      origin: "https://buildupstairs.com",
      company_id: "ad516070-8e92-43a4-aebf-3a4b5c6d7e8f",
      revision: 7,
      synced_at: "2026-11-11T09:30:00.000Z",
      notes: 2,
    };
    await writeFile(join(root, ".upstairs/sync.json"), JSON.stringify(syncFile));
    const local = new Date(syncFile.synced_at);
    const two = (n: number): string => String(n).padStart(2, "0");
    const date = `${local.getFullYear()}-${two(local.getMonth() + 1)}-${two(local.getDate())}`;
    const time = `${two(local.getHours())}:${two(local.getMinutes())}`;
    const { code, io } = await status(root);
    expect(code).toBe(0);
    expect(io.stdout.slice(-3)).toEqual([
      "",
      `Last sync with your Desk: ${date} ${time}`,
      "That sync wrote 2 notes to upstairs/sync-conflicts.md.",
    ]);
    // A sync without notes names none; a sync file that does not read gives no line.
    await writeFile(join(root, ".upstairs/sync.json"), JSON.stringify({ ...syncFile, notes: 0 }));
    expect((await status(root)).io.stdout.at(-1)).toBe(`Last sync with your Desk: ${date} ${time}`);
    await writeFile(join(root, ".upstairs/sync.json"), "not json");
    expect((await status(root)).out).not.toContain("sync");
  });

  describe("which tools read the plan (week-2 plan, Task 3)", () => {
    /** Lumen after team apply, with the files `setup` adds before it. */
    async function applied(setup: (root: string) => Promise<void>): Promise<string> {
      const root = await lumenRepo();
      await setup(root);
      expect(await run(["team", "apply"], makeIo(root))).toBe(0);
      return root;
    }

    /** The lines between the last plan item and the blank line before the team. */
    function reachLines(stdout: string[]): string[] {
      const start = stdout.indexOf("[x] P2 Call five trial users") + 1;
      return stdout.slice(start, stdout.indexOf("", start));
    }

    it("names Claude Code and Codex when both read AGENTS.md", async () => {
      const root = await applied(async (r) => {
        await writeFile(join(r, "CLAUDE.md"), "# Ours\n");
        await mkdir(join(r, ".codex"));
      });
      const { code, io } = await status(root);
      expect(code).toBe(0);
      expect(reachLines(io.stdout)).toEqual([
        "Claude Code and Codex read this plan from AGENTS.md.",
      ]);
    });

    it("names one tool in the singular", async () => {
      const root = await applied(async (r) => {
        await mkdir(join(r, ".codex"));
      });
      expect(reachLines((await status(root)).io.stdout)).toEqual([
        "Codex reads this plan from AGENTS.md.",
      ]);
    });

    it("says no tool is set up here", async () => {
      const root = await applied(async () => {});
      expect(reachLines((await status(root)).io.stdout)).toEqual([
        "No tool reads this plan yet: upstairs finds no Claude Code or Codex setup in this project.",
      ]);
    });

    it("says when AGENTS.md has an older plan", async () => {
      const root = await applied(async (r) => {
        await mkdir(join(r, ".codex"));
      });
      await edit(root, "upstairs/plan.md", "Publish three onboarding", "Publish four onboarding");
      const { code, io } = await status(root);
      expect(code).toBe(0);
      expect(io.stdout).toContain(
        "AGENTS.md holds an older version of this plan, so your tools read that one. Run npx upstairs team apply.",
      );
      expect(io.stdout.join("\n")).not.toContain("read this plan from AGENTS.md");
    });

    it("names the file that keeps a tool from the plan", async () => {
      const root = await applied(async (r) => {
        await mkdir(join(r, ".codex"));
      });
      await writeFile(join(root, "CLAUDE.local.md"), "# Mine\n");
      await writeFile(join(root, "AGENTS.override.md"), "# Override\n");
      expect(reachLines((await status(root)).io.stdout)).toEqual([
        "No tool reads this plan yet.",
        "CLAUDE.local.md stops Claude Code from reading AGENTS.md, so it does not read this plan. Add the line @AGENTS.md to the top of CLAUDE.local.md.",
        "AGENTS.override.md sits next to AGENTS.md, so Codex reads that file and not this plan.",
      ]);
    });

    it("names a CLAUDE.md without the import", async () => {
      const root = await applied(async (r) => {
        await mkdir(join(r, ".codex"));
      });
      await writeFile(join(root, "CLAUDE.md"), "# Ours\n");
      expect(reachLines((await status(root)).io.stdout)).toEqual([
        "Codex reads this plan from AGENTS.md.",
        "CLAUDE.md does not import AGENTS.md, so Claude Code does not read this plan. Run npx upstairs team apply.",
      ]);
    });

    it("cannot tell for a CLAUDE.md that is a link", async () => {
      const root = await applied(async (r) => {
        await writeFile(join(r, "ours.md"), "@AGENTS.md\n");
        await symlink(join(r, "ours.md"), join(r, "CLAUDE.md"));
      });
      expect(reachLines((await status(root)).io.stdout)).toEqual([
        "No tool reads this plan yet.",
        "upstairs cannot read CLAUDE.md, so it cannot tell whether Claude Code reads this plan.",
      ]);
    });

    it("cannot tell when the section of AGENTS.md is broken", async () => {
      const root = await applied(async () => {});
      await edit(root, "AGENTS.md", "<!-- upstairs:end -->", "");
      expect(reachLines((await status(root)).io.stdout)).toEqual([
        "upstairs cannot read its section of AGENTS.md, so it cannot tell which tool reads this plan. Run npx upstairs doctor to see why.",
      ]);
    });

    it("writes nothing when tools read the plan", async () => {
      const root = await applied(async (r) => {
        await writeFile(join(r, "CLAUDE.md"), "# Ours\n");
        await mkdir(join(r, ".codex"));
      });
      const before = await snapshotTree(root);
      await status(root);
      expect(await snapshotTree(root)).toEqual(before);
    });

    it("says nothing about tools when the files in upstairs/ have issues", async () => {
      const root = await lumenRepo();
      await edit(root, "upstairs/agents/juno.md", "room: growth", "room: sales");
      const { io } = await status(root);
      expect(io.stdout.join("\n")).not.toContain("this plan");
    });
  });

  it("writes nothing", async () => {
    const root = await lumenRepo();
    const before = await snapshotTree(root);
    await status(root);
    await status(root, { now: new Date("2026-12-01T09:00:00Z") });
    expect(await snapshotTree(root)).toEqual(before);
  });

  it("refuses an argument", async () => {
    const root = await lumenRepo();
    const { code, io } = await status(root, { args: ["--all"] });
    expect(code).toBe(2);
    expect(io.stderr[0]).toBe('upstairs has no option "--all".');
    const second = await status(root, { args: ["now"] });
    expect(second.code).toBe(2);
    expect(second.io.stderr[0]).toBe('upstairs status takes no argument "now".');
  });

  it("prints its usage for --help", async () => {
    const root = await lumenRepo();
    const { code, io } = await status(root, { args: ["--help"] });
    expect(code).toBe(0);
    expect(io.stdout).toEqual(["Usage: npx upstairs status"]);
  });
});
