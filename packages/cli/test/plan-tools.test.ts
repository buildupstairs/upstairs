import { cp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { loadFolder, type CompanyFolder } from "@upstairs/core";
import { afterEach, describe, expect, it } from "vitest";
import { copy } from "../src/copy.ts";
import { agentsSection, subagentFile } from "../src/generate.ts";
import { run } from "../src/main.ts";
import { makeIo, tempRepo } from "./helpers.ts";

// Plan shares per tool, option A (founder, 2026-12-21): `tool` on a plan item names whose part
// it is; the AGENTS.md section names it at the item, and `upstairs status` lists each tool's
// part. And 0.1.2 reads a plan item's unknown keys: doctor notes them with a hint to update and
// does not fail.

const LUMEN = join(import.meta.dirname, "../../core/test/fixtures/lumen/upstairs");
const made: string[] = [];
afterEach(async () => {
  await Promise.all(made.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const P1 =
  "  - id: P1\n    text: Publish three onboarding articles\n    agent: juno\n    done: false\n";

async function lumen(itemLines: string): Promise<string> {
  const root = await tempRepo();
  made.push(root);
  await cp(LUMEN, join(root, "upstairs"), { recursive: true });
  const path = join(root, "upstairs", "plan.md");
  const text = await readFile(path, "utf8");
  if (!text.includes(P1)) throw new Error("the Lumen plan changed");
  await writeFile(path, text.replace(P1, itemLines));
  return root;
}

async function folderOf(root: string): Promise<CompanyFolder> {
  const { folder, issues } = await loadFolder(root);
  expect(issues).toEqual([]);
  return folder as CompanyFolder;
}

const SHARES =
  "  - id: P1\n    text: Build the CSV import\n    tool: claude-code\n    done: false\n" +
  "  - id: P3\n    text: Write the import's tests\n    tool: codex\n    done: false\n" +
  "  - id: P4\n    text: Draft the launch note\n    done: false\n";

describe("each tool's part of the plan", () => {
  it("is named at its item in the AGENTS.md section; an item with no tool stays as it was", async () => {
    const section = agentsSection(await folderOf(await lumen(SHARES)));
    expect(section).toContain(copy.generated.planItem("P1", "Build the CSV import", "claude-code"));
    expect(section).toContain("- P1: Build the CSV import (part for Claude Code)");
    expect(section).toContain("- P3: Write the import's tests (part for Codex)");
    expect(section).toContain("- P4: Draft the launch note\n");
  });

  it("is listed by upstairs status, by tool", async () => {
    const root = await lumen(SHARES);
    const io = makeIo(root);
    expect(await run(["status"], io)).toBe(0);
    const out = io.stdout.join("\n");
    expect(out).toContain(
      copy.status.parts([
        ["claude-code", ["P1"]],
        ["codex", ["P3"]],
      ]),
    );
    expect(out).toContain("Parts: Claude Code P1 · Codex P3");
  });

  it("says nothing about parts when no item names a tool", async () => {
    const root = await lumen(P1);
    const io = makeIo(root);
    await run(["status"], io);
    expect(io.stdout.join("\n")).not.toContain("Parts:");
  });
});

describe("unknown keys at the top of the plan and in an agent file", () => {
  async function newer(): Promise<string> {
    const root = await lumen(P1);
    const plan = join(root, "upstairs", "plan.md");
    const agent = join(root, "upstairs", "agents", "juno.md");
    await writeFile(
      plan,
      (await readFile(plan, "utf8")).replace("items:\n", "theme: launch\nitems:\n"),
    );
    await writeFile(
      agent,
      (await readFile(agent, "utf8"))
        .replace("  key: clicks_7d\n", "  key: clicks_7d\n  window: 7\n")
        .replace("name: Juno\n", "name: Juno\ntone: calm\n"),
    );
    return root;
  }

  it("pass doctor with one note per file, that names spelling and the update", async () => {
    const root = await newer();
    expect(await run(["team", "apply"], makeIo(root))).toBe(0);
    const io = makeIo(root);
    expect(await run(["doctor"], io)).toBe(0);
    const out = io.stdout.join("\n");
    expect(out).toContain(copy.doctor.unknownFields("upstairs/plan.md", undefined, ["theme"]));
    expect(out).toContain(
      copy.doctor.unknownFields("upstairs/agents/juno.md", undefined, ["tone", "metric.window"]),
    );
    expect(out).toContain("Check the spelling");
  });

  it("stay in plan.md when upstairs writes it, and never reach a generated file", async () => {
    const root = await newer();
    const io = makeIo(root, { now: () => new Date("2026-11-10T10:00:00Z") });
    expect(await run(["parked", "plan", "I1"], io)).toBe(0);
    expect(await readFile(join(root, "upstairs", "plan.md"), "utf8")).toContain("theme: launch\n");
    const folder = await folderOf(root);
    const [juno] = folder.agents;
    if (juno === undefined) throw new Error("no Juno in the fixture");
    expect(agentsSection(folder) + subagentFile(juno, folder)).not.toMatch(
      /theme|tone: calm|window/,
    );
  });

  it("still fail doctor for a known field that is wrong", async () => {
    const root = await newer();
    const agent = join(root, "upstairs", "agents", "juno.md");
    await writeFile(agent, (await readFile(agent, "utf8")).replace("room: growth", "room: attic"));
    expect(await run(["doctor"], makeIo(root))).toBe(1);
  });
});

describe("a plan item's unknown keys", () => {
  const NEWER =
    "  - id: P1\n    text: Publish three onboarding articles\n    agent: juno\n    reach: weekly\n    done: false\n";

  it("pass doctor with a note to update, not a problem", async () => {
    const root = await lumen(NEWER);
    expect(await run(["team", "apply"], makeIo(root))).toBe(0);
    const io = makeIo(root);
    const code = await run(["doctor"], io);
    const out = io.stdout.join("\n");
    expect(out).toContain(copy.doctor.unknownFields("upstairs/plan.md", "P1", ["reach"]));
    expect(out).toContain("npx upstairs@latest");
    expect(code).toBe(0);
  });

  it("stay in the file when upstairs writes the plan again", async () => {
    const root = await lumen(NEWER);
    // `parked plan` writes plan.md again, with the idea as its next item.
    const io = makeIo(root, { now: () => new Date("2026-11-10T10:00:00Z") });
    expect(await run(["parked", "plan", "I1"], io)).toBe(0);
    const text = await readFile(join(root, "upstairs", "plan.md"), "utf8");
    expect(text).toContain("    reach: weekly\n");
    const folder = await folderOf(root);
    expect(folder.plan?.items.length).toBeGreaterThan(2);
    expect(folder.plan?.items[0]?.unknown).toEqual({ reach: "weekly" });
  });
});
