import { createHash } from "node:crypto";
import { cp, mkdir, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  CHECK_VERSION,
  LOCK_FILE,
  parseAgent,
  parseDecisions,
  type Agent,
  type Decision,
} from "@upstairs/core";
import { afterEach, describe, expect, it } from "vitest";
import { copy } from "../src/copy.ts";
import { saveCredential } from "../src/credentials.ts";
import { IMPORT_RECORD, parseImportRecord, type ImportRecord } from "../src/import-record.ts";
import { run } from "../src/main.ts";
import { makeIo, snapshotTree, tempDir, tempRepo, type TestIo } from "./helpers.ts";
import { COMPANY, fakeSync, ORIGIN, TOKEN } from "./sync-server.ts";

// `upstairs skills import <folder> [--agent <slug>] [--accept]` (plan P9, Task 3) on Task 1's
// fixtures and the Lumen folder. Each fixture is copied into a temp folder without its EXPECT
// file, which is test data and no part of the skill (the check reads it as code).

const FIXTURES = join(import.meta.dirname, "../../core/test/fixtures/skill-check");
const LUMEN = join(import.meta.dirname, "../../core/test/fixtures/lumen/upstairs");
const CURATED = join(import.meta.dirname, "../../skills");
const NOW = new Date("2026-11-11T09:30:00Z");

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

async function track(make: Promise<string>): Promise<string> {
  const d = await make;
  dirs.push(d);
  return d;
}

/** A temp folder that holds the fixture `kind/name` as `name/`, without EXPECT; its path. */
async function fixture(kind: "good" | "bad", name: string): Promise<string> {
  const base = await track(tempDir());
  await cp(join(FIXTURES, kind, name), join(base, name), {
    recursive: true,
    filter: (source) => !source.endsWith("/EXPECT"),
  });
  return join(base, name);
}

/** `init`, then Lumen in `upstairs/`: a project root, with `.claude/` when `claude` is set. */
async function project(opts: { claude?: boolean } = {}): Promise<string> {
  const root = await track(tempRepo());
  if (opts.claude === true) await mkdir(join(root, ".claude"));
  expect((await cli(root, "init")).code).toBe(0);
  await cp(LUMEN, join(root, "upstairs"), { recursive: true });
  return root;
}

async function cli(cwd: string, ...argv: string[]): Promise<{ code: number; io: TestIo }> {
  const io = makeIo(cwd, { now: () => NOW });
  const code = await run(argv, io);
  return { code, io };
}

const importSkill = (root: string, ...args: string[]): Promise<{ code: number; io: TestIo }> =>
  cli(root, "skills", "import", ...args);

async function record(root: string, dir: string, name: string): Promise<ImportRecord> {
  const text = await readFile(join(root, dir, name, IMPORT_RECORD), "utf8");
  const parsed = parseImportRecord(text);
  if (parsed === undefined) throw new Error(`${dir}/${name}/${IMPORT_RECORD} does not parse`);
  return parsed;
}

async function decisions(root: string): Promise<Decision[]> {
  const read = parseDecisions(await readFile(join(root, "upstairs/decisions.md"), "utf8"), "d");
  if (!read.ok) throw new Error(JSON.stringify(read.issues));
  return read.value;
}

async function juno(root: string): Promise<Agent> {
  const read = parseAgent(await readFile(join(root, "upstairs/agents/juno.md"), "utf8"), "a");
  if (!read.ok) throw new Error(JSON.stringify(read.issues));
  return read.value;
}

const imported = (name: string): string => copy.skills.imported(name, undefined);

describe("upstairs skills import", () => {
  it("imports a skill that passes: its files exactly, the record, no decision", async () => {
    const root = await project();
    const source = await fixture("good", "with-template");
    const before = await readFile(join(root, "upstairs/decisions.md"), "utf8");
    const { code, io } = await importSkill(root, source);
    expect(code).toBe(0);
    expect(io.stdout).toEqual([
      "Checked with-template: no problems found.",
      imported("with-template"),
    ]);
    expect(io.stdout.at(-1)).toBe("Imported with-template into .agents/skills/with-template.");
    expect(io.stderr).toEqual([]);

    const target = join(root, ".agents/skills/with-template");
    for (const file of ["SKILL.md", "assets/template.md"]) {
      expect(await readFile(join(target, file))).toEqual(await readFile(join(source, file)));
    }
    expect(Object.keys(await snapshotTree(target)).sort()).toEqual([
      IMPORT_RECORD,
      "SKILL.md",
      "assets/",
      "assets/template.md",
    ]);
    const rec = await record(root, ".agents/skills", "with-template");
    expect(rec).toMatchObject({
      skill: "with-template",
      source: "with-template",
      checkedAt: NOW.toISOString(),
      checkVersion: CHECK_VERSION,
      verdict: "pass",
      findings: [],
      accepted: false,
    });
    expect(rec.hash).toMatch(/^[0-9a-f]{64}$/);
    // The source is the folder's base name, never the path it came from.
    expect(await readFile(join(target, IMPORT_RECORD), "utf8")).not.toContain(source);
    // No curated sidecar, so the curated installer leaves the folder alone.
    expect(Object.keys(await snapshotTree(target))).not.toContain(".upstairs");
    expect(await readFile(join(root, "upstairs/decisions.md"), "utf8")).toBe(before);
    // Without Claude Code there is no .claude/skills copy.
    expect(Object.keys(await snapshotTree(root))).not.toContain(".claude/skills/with-template/");
  });

  it("adds the skill to the agent with --agent, once", async () => {
    const root = await project();
    const source = await fixture("good", "plain-writing");
    const { code, io } = await importSkill(root, source, "--agent", "juno");
    expect(code).toBe(0);
    expect(io.stdout.at(-1)).toBe(
      "Imported plain-writing into .agents/skills/plain-writing. Juno now uses it.",
    );
    expect((await juno(root)).skills).toEqual([
      "seo-brief",
      "article-writing",
      "writing-rules",
      "plain-writing",
    ]);
    // A second import of the same skill replaces its folder and lists it once.
    expect((await importSkill(root, "--agent", "juno", source)).code).toBe(0);
    expect((await juno(root)).skills.filter((s) => s === "plain-writing")).toEqual([
      "plain-writing",
    ]);
  });

  it("writes nothing and exits 3 for a caution without --accept", async () => {
    const root = await project();
    const source = await fixture("good", "format-script");
    const before = await snapshotTree(root);
    const { code, io } = await importSkill(root, source, "--agent", "juno");
    expect(code).toBe(3);
    expect(io.stdout[0]).toBe("Checked format-script: 1 caution needs your OK.");
    expect(io.stdout.slice(-2)).toEqual([
      "Ask the founder whether to import it anyway.",
      `To import it, the founder runs npx upstairs skills import ${source} --agent juno --accept.`,
    ]);
    expect(await snapshotTree(root)).toEqual(before);
  });

  it("imports a caution with --accept, with the record and the founder's decision", async () => {
    const root = await project();
    const source = await fixture("good", "format-script");
    const { code, io } = await importSkill(root, source, "--accept");
    expect(code).toBe(0);
    expect(io.stdout).toEqual([
      "Checked format-script: 1 caution needs your OK.",
      `  Caution scripts/format.py ${copy.skills.rules.runs_code}`,
      imported("format-script"),
    ]);
    const rec = await record(root, ".agents/skills", "format-script");
    expect(rec).toMatchObject({
      verdict: "caution",
      accepted: true,
      findings: [{ rule: "runs_code", level: "caution", file: "scripts/format.py", line: null }],
    });
    expect(await readFile(join(root, ".agents/skills/format-script/scripts/format.py"))).toEqual(
      await readFile(join(source, "scripts/format.py")),
    );
    const log = await decisions(root);
    expect(log.map((d) => d.id)).toEqual(["D1", "D2", "D3"]);
    expect(log.at(-1)).toEqual({
      id: "D3",
      date: "2026-11-11",
      origin: "founder",
      source: "upstairs skills import",
      text: "Imported the skill format-script and accepted its cautions. The skill holds a script your agent can run.",
    });
  });

  it("names every accepted rule once in the decision", async () => {
    const root = await project();
    const source = await fixture("good", "format-script");
    // A link adds network_access; a second script adds runs_code again.
    await writeFile(join(source, "scripts/other.sh"), "echo hi\n");
    await writeFile(
      join(source, "SKILL.md"),
      `${await readFile(join(source, "SKILL.md"), "utf8")}\nSee https://example.com/docs.\n`,
    );
    const { code, io } = await importSkill(root, source, "--accept");
    expect(code).toBe(0);
    // The report groups the two scripts on one line, as skills check does.
    expect(io.stdout[0]).toBe("Checked format-script: 2 cautions need your OK.");
    expect(io.stdout).toContain(
      `  Caution 2 places, scripts/format.py, scripts/other.sh: ${copy.skills.rules.runs_code}`,
    );
    expect((await decisions(root)).at(-1)?.text).toBe(
      "Imported the skill format-script and accepted its cautions. The skill links to a web address or connects to the internet. The skill holds a script your agent can run.",
    );
  });

  it("accepts --accept for a skill that passes, with no decision", async () => {
    const root = await project();
    const source = await fixture("good", "plain-writing");
    expect((await importSkill(root, source, "--accept")).code).toBe(0);
    expect((await record(root, ".agents/skills", "plain-writing")).accepted).toBe(false);
    expect((await decisions(root)).length).toBe(2);
  });

  it("writes nothing for a refused skill, even with --accept", async () => {
    const root = await project();
    const source = await fixture("bad", "exfiltration");
    const before = await snapshotTree(root);
    const { code, io } = await importSkill(root, source, "--accept", "--agent", "juno");
    expect(code).toBe(1);
    expect(io.stdout.at(-1)).toBe(copy.skills.refuseHint);
    expect(await snapshotTree(root)).toEqual(before);
  });

  it("writes nothing for a folder that cannot be checked", async () => {
    const root = await project();
    const before = await snapshotTree(root);
    const { code, io } = await importSkill(root, "nope");
    expect(code).toBe(1);
    expect(io.stderr).toEqual([copy.skills.problems.not_a_folder("nope", null)]);
    expect(await snapshotTree(root)).toEqual(before);
  });

  it("refuses a curated name and leaves the curated folder byte for byte", async () => {
    const root = await project({ claude: true });
    const base = await track(tempDir());
    await cp(join(CURATED, "writing-rules"), join(base, "writing-rules"), { recursive: true });
    const before = await snapshotTree(root);
    expect(Object.keys(before)).toContain(".agents/skills/writing-rules/SKILL.md");
    const { code, io } = await importSkill(root, join(base, "writing-rules"), "--accept");
    expect(code).toBe(1);
    expect(io.stderr).toEqual([copy.skills.nameTaken("writing-rules", null)]);
    expect(await snapshotTree(root)).toEqual(before);
  });

  it("refuses a name another folder holds, and leaves that folder alone", async () => {
    const root = await project();
    const theirs = join(root, ".agents/skills/plain-writing");
    await mkdir(theirs, { recursive: true });
    await writeFile(join(theirs, "SKILL.md"), "mine\n");
    const before = await snapshotTree(root);
    const { code, io } = await importSkill(root, await fixture("good", "plain-writing"));
    expect(code).toBe(1);
    expect(io.stderr).toEqual([
      copy.skills.nameTaken("plain-writing", ".agents/skills/plain-writing"),
    ]);
    expect(await snapshotTree(root)).toEqual(before);
  });

  it("refuses a folder whose record names another skill", async () => {
    const root = await project();
    const source = await fixture("good", "plain-writing");
    expect((await importSkill(root, source)).code).toBe(0);
    const path = join(root, ".agents/skills/plain-writing", IMPORT_RECORD);
    await writeFile(
      path,
      (await readFile(path, "utf8")).replace('"skill": "plain-writing"', '"skill": "other"'),
    );
    const before = await snapshotTree(root);
    expect((await importSkill(root, source)).code).toBe(1);
    expect(await snapshotTree(root)).toEqual(before);
  });

  it("replaces an earlier import of the same skill", async () => {
    const root = await project();
    const source = await fixture("good", "with-template");
    expect((await importSkill(root, source)).code).toBe(0);
    // A file the new version no longer has goes; a changed file is the new one.
    await rm(join(source, "assets"), { recursive: true });
    await writeFile(
      join(source, "SKILL.md"),
      (await readFile(join(source, "SKILL.md"), "utf8")).replace("You", "You, the agent,"),
    );
    const first = await record(root, ".agents/skills", "with-template");
    const { code } = await importSkill(root, source);
    expect(code).toBe(0);
    const target = join(root, ".agents/skills/with-template");
    expect(Object.keys(await snapshotTree(target)).sort()).toEqual([IMPORT_RECORD, "SKILL.md"]);
    expect(await readFile(join(target, "SKILL.md"))).toEqual(
      await readFile(join(source, "SKILL.md")),
    );
    expect((await record(root, ".agents/skills", "with-template")).hash).not.toBe(first.hash);
    // Nothing is left over next to the skill.
    expect((await readdir(join(root, ".agents/skills"))).filter((n) => n.startsWith("."))).toEqual(
      [],
    );
  });

  it("says the skill is imported when the agent files cannot be brought up to date", async () => {
    const root = await project({ claude: true });
    // A broken upstairs section in AGENTS.md: the generators refuse it.
    await writeFile(join(root, "AGENTS.md"), "<!-- upstairs:begin -->\nhalf a section\n");
    const { code, io } = await importSkill(
      root,
      await fixture("good", "plain-writing"),
      "--agent",
      "juno",
    );
    expect(code).toBe(1);
    expect(io.stdout.at(-1)).toBe(
      "Imported plain-writing into .agents/skills/plain-writing. Juno now uses it.",
    );
    expect(io.stderr.at(-1)).toBe(copy.skills.notRegenerated);
    expect(io.stderr.join("\n")).not.toContain(copy.team.notApplied);
    expect((await juno(root)).skills).toContain("plain-writing");
    expect((await record(root, ".agents/skills", "plain-writing")).skill).toBe("plain-writing");
  });

  it("writes nothing for an unknown --agent", async () => {
    const root = await project();
    const before = await snapshotTree(root);
    const { code, io } = await importSkill(
      root,
      await fixture("good", "plain-writing"),
      "--agent",
      "nobody",
    );
    expect(code).toBe(1);
    expect(io.stderr).toEqual([copy.skills.noAgent("nobody")]);
    expect(await snapshotTree(root)).toEqual(before);
  });

  it("copies into .claude/skills too when Claude Code is detected", async () => {
    const root = await project({ claude: true });
    const source = await fixture("good", "with-template");
    expect((await importSkill(root, source)).code).toBe(0);
    for (const dir of [".agents/skills", ".claude/skills"]) {
      const target = join(root, dir, "with-template");
      expect(await readFile(join(target, "assets/template.md"))).toEqual(
        await readFile(join(source, "assets/template.md")),
      );
      expect((await record(root, dir, "with-template")).skill).toBe("with-template");
    }
  });

  it("imports images and fonts byte for byte, with their sizes and hashes in the record", async () => {
    const root = await project({ claude: true });
    const source = await fixture("good", "with-images");
    const { code, io } = await importSkill(root, source, "--accept");
    expect(code).toBe(0);
    expect(io.stdout).toEqual([
      "Checked with-images: 1 caution needs your OK.",
      "  Caution assets/font.woff2 The skill holds 2 images, fonts or other files the check cannot read.",
      imported("with-images"),
    ]);
    const sha = async (path: string): Promise<string> =>
      createHash("sha256")
        .update(await readFile(path))
        .digest("hex");
    for (const dir of [".agents/skills", ".claude/skills"]) {
      const target = join(root, dir, "with-images");
      expect(Object.keys(await snapshotTree(target)).sort()).toEqual([
        IMPORT_RECORD,
        "SKILL.md",
        "assets/",
        "assets/font.woff2",
        "assets/logo.webp",
      ]);
      for (const file of ["SKILL.md", "assets/font.woff2", "assets/logo.webp"]) {
        expect(await readFile(join(target, file)), `${dir} ${file}`).toEqual(
          await readFile(join(source, file)),
        );
      }
      const rec = await record(root, dir, "with-images");
      expect(rec).toMatchObject({
        verdict: "caution",
        accepted: true,
        findings: [
          { rule: "unreadable_files", level: "caution", file: "assets/font.woff2", line: null },
        ],
      });
      expect(rec.media).toEqual([
        {
          path: "assets/font.woff2",
          bytes: 1_032,
          sha256: await sha(join(source, "assets/font.woff2")),
        },
        {
          path: "assets/logo.webp",
          bytes: 44,
          sha256: await sha(join(source, "assets/logo.webp")),
        },
      ]);
    }
    expect((await decisions(root)).at(-1)?.text).toBe(
      "Imported the skill with-images and accepted its cautions. The skill holds 2 images, fonts or other files the check cannot read.",
    );
  });

  it("exits 1 with the no-folder line outside a project, and writes nothing", async () => {
    const cwd = await track(tempRepo());
    const before = await snapshotTree(cwd);
    const { code, io } = await importSkill(cwd, await fixture("good", "plain-writing"));
    expect(code).toBe(1);
    expect(io.stderr).toEqual([copy.team.noFolder]);
    expect(await snapshotTree(cwd)).toEqual(before);
  });

  it("refuses a skill that carries a file upstairs keeps for itself", async () => {
    const root = await project();
    const source = await fixture("good", "plain-writing");
    await writeFile(join(source, IMPORT_RECORD), "{}\n");
    const before = await snapshotTree(root);
    const { code, io } = await importSkill(root, source, "--accept");
    expect(code).toBe(1);
    expect(io.stderr).toEqual([copy.skills.reservedFile("plain-writing", IMPORT_RECORD)]);
    expect(await snapshotTree(root)).toEqual(before);
  });

  it("exits 2 with the usage for a wrong call", async () => {
    for (const args of [
      [],
      ["--accept"],
      ["a", "b"],
      ["a", "--agent"],
      ["a", "--agent", "Not A Slug"],
      ["a", "--agent", "x", "--agent", "y"],
      ["a", "--deep"],
    ]) {
      const cwd = await track(tempDir());
      const { code, io } = await importSkill(cwd, ...args);
      expect(code, args.join(" ")).toBe(2);
      expect(io.stderr.at(-1)).toBe(copy.skills.usage);
    }
  });

  it("is listed in the help", () => {
    expect(copy.help("0.0.0")).toContainEqual(
      expect.stringMatching(/^ {2}skills import <folder> /),
    );
  });

  it("says so and writes nothing when the lock stays taken", async () => {
    const root = await project();
    const source = await fixture("good", "plain-writing");
    // A fresh lock of another process, which the command does not take over as stale.
    await writeFile(join(root, "upstairs", LOCK_FILE), '{"pid":1,"time":"x","id":"other"}\n');
    const before = await snapshotTree(root);
    const refresh = setInterval(() => {
      const now = new Date();
      void utimes(join(root, "upstairs", LOCK_FILE), now, now).catch(() => undefined);
    }, 1000);
    try {
      const { code, io } = await importSkill(root, source, "--agent", "juno");
      expect(code).toBe(1);
      expect(io.stderr).toEqual([copy.busy]);
    } finally {
      clearInterval(refresh);
    }
    expect(await snapshotTree(root)).toEqual(before);
  }, 20_000);
});

describe("upstairs skills import and sync", () => {
  /** A Lumen project on a device signed in to a fake server, synced once. */
  async function signedIn(): Promise<{
    root: string;
    env: Record<string, string>;
    server: ReturnType<typeof fakeSync>;
  }> {
    const root = await project();
    const env = { XDG_CONFIG_HOME: await track(tempDir()) };
    await saveCredential(env, ORIGIN, {
      token: TOKEN,
      companyId: COMPANY,
      companyName: "Lumen",
      label: "laptop",
      createdAt: NOW.toISOString(),
    });
    const server = fakeSync();
    expect(await run(["sync"], makeIo(root, { env, fetch: server.fetch, now: () => NOW }))).toBe(0);
    return { root, env, server };
  }

  it("signed in, syncs the agent's skill and the founder's decision after the import", async () => {
    const { root, env, server } = await signedIn();
    const io = makeIo(root, { env, fetch: server.fetch, now: () => NOW });
    const source = await fixture("good", "format-script");
    expect(await run(["skills", "import", source, "--agent", "juno", "--accept"], io)).toBe(0);
    expect(io.stderr).toEqual([]);
    expect(server.state().agents.find((a) => a.slug === "juno")?.skills).toContain("format-script");
    expect(server.state().decisions.at(-1)?.source).toBe("upstairs skills import");
  });

  it("signed in, makes no network call when nothing in upstairs/ changed", async () => {
    const { root, env } = await signedIn();
    // makeIo's own fetch throws on any call.
    const io = makeIo(root, { env, now: () => NOW });
    expect(await run(["skills", "import", await fixture("good", "plain-writing")], io)).toBe(0);
    expect(io.stderr).toEqual([]);
  });
});
