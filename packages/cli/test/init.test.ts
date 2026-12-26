import { existsSync } from "node:fs";
import { cp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { copy } from "../src/copy.ts";
import { BEGIN, END, MARKER, agentsSection } from "../src/generate.ts";
import { run } from "../src/main.ts";
import { makeIo, snapshotTree, tempDir, tempRepo } from "./helpers.ts";

// Lets one test point the CLI at a skills folder that lacks a setup skill.
const shipped = vi.hoisted(() => ({ dir: undefined as string | undefined }));
vi.mock("../src/io.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/io.ts")>();
  return { ...real, skillsDir: () => shipped.dir ?? real.skillsDir() };
});

const dirs: string[] = [];

afterEach(async () => {
  shipped.dir = undefined;
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

async function track(dir: Promise<string>): Promise<string> {
  const d = await dir;
  dirs.push(d);
  return d;
}

const SKILLS = join(import.meta.dirname, "../../skills");
const LUMEN = join(import.meta.dirname, "../../core/test/fixtures/lumen/upstairs");
const SETUP_SKILLS = ["upstairs-interview", "upstairs-team-builder", "writing-rules"];
const NEXT = "Next: ask your coding agent to run the upstairs-interview skill.";
const OFFER = copy.init.offerWeek;
const HAS_COMPANY = "This project already has an upstairs folder. Run npx upstairs status.";
const BROKEN =
  "AGENTS.md has a broken upstairs section. Delete the lines from <!-- upstairs:begin --> to <!-- upstairs:end -->, keep the rest, then run npx upstairs team apply.";

describe("upstairs init", () => {
  it("sets up a fresh repo", async () => {
    const root = await track(tempRepo());
    const io = makeIo(root);
    expect(await run(["init"], io)).toBe(0);

    const readme = await readFile(join(root, "upstairs/README.md"), "utf8");
    expect(readme.trimEnd().split("\n")).toHaveLength(3);
    expect(readme).toContain("upstairs-interview");
    for (const skill of SETUP_SKILLS) {
      const path = join(root, ".agents/skills", skill, "SKILL.md");
      expect(await readFile(path, "utf8")).toBe(
        await readFile(join(SKILLS, skill, "SKILL.md"), "utf8"),
      );
    }
    const agents = await readFile(join(root, "AGENTS.md"), "utf8");
    expect(agents).toBe(`${agentsSection({})}\n`);
    expect(agents).toContain(`${BEGIN}\n${MARKER}\n`);
    expect(agents.trimEnd().endsWith(END)).toBe(true);
    expect(existsSync(join(root, "upstairs/company.md"))).toBe(false);

    expect(io.stdout.slice(-2)).toEqual([NEXT, OFFER]);
    expect(io.stdout).toContain(copy.init.ready(root));
    for (const path of ["upstairs/README.md", "AGENTS.md", ".agents/skills/writing-rules"]) {
      expect(io.stdout).toContain(copy.init.wrote(path));
    }
    expect(io.stderr).toEqual([]);
  });

  it("adds @AGENTS.md to the founder's CLAUDE.md and the skills to .claude/skills", async () => {
    const root = await track(tempRepo());
    await writeFile(join(root, "CLAUDE.md"), "# Ours\n");
    const io = makeIo(root);
    expect(await run(["init"], io)).toBe(0);
    expect(await readFile(join(root, "CLAUDE.md"), "utf8")).toBe("@AGENTS.md\n\n# Ours\n");
    const added =
      "Added @AGENTS.md to the top of CLAUDE.md so Claude Code reads the upstairs rules.";
    expect(io.stdout.filter((l) => l === added)).toHaveLength(1);
    expect(io.stdout).toContain(copy.init.wrote(".claude/skills/upstairs-interview"));
    expect(existsSync(join(root, ".claude/skills/upstairs-interview/SKILL.md"))).toBe(true);
    expect(io.stdout.slice(-2)).toEqual([NEXT, OFFER]);
    expect(io.stderr).toEqual([]);

    const again = makeIo(root);
    expect(await run(["init"], again)).toBe(0);
    expect(again.stdout).not.toContain(added);
    expect(await readFile(join(root, "CLAUDE.md"), "utf8")).toBe("@AGENTS.md\n\n# Ours\n");
  });

  it("leaves a CLAUDE.md symlink alone and says so", async () => {
    const root = await track(tempRepo());
    await writeFile(join(root, "notes.md"), "# Ours\n");
    await symlink("notes.md", join(root, "CLAUDE.md"));
    const io = makeIo(root);
    expect(await run(["init"], io)).toBe(0);
    expect(io.stderr).toEqual([copy.leftAlone("CLAUDE.md")]);
    expect(await readFile(join(root, "notes.md"), "utf8")).toBe("# Ours\n");
  });

  it("writes inside the repo when a folder above it holds an empty upstairs/", async () => {
    const parent = await track(tempDir());
    await mkdir(join(parent, "upstairs"));
    await mkdir(join(parent, "newapp", ".git"), { recursive: true });
    const io = makeIo(join(parent, "newapp"));
    expect(await run(["init"], io)).toBe(0);
    expect(io.stdout).toContain(copy.init.ready(join(parent, "newapp")));
    expect(existsSync(join(parent, "newapp", "AGENTS.md"))).toBe(true);
    expect(existsSync(join(parent, "newapp", "upstairs", "README.md"))).toBe(true);
    for (const path of ["AGENTS.md", ".agents/", "upstairs/README.md"]) {
      expect(existsSync(join(parent, path)), path).toBe(false);
    }
  });

  it("refuses a project that has a company", async () => {
    const root = await track(tempRepo());
    await cp(LUMEN, join(root, "upstairs"), { recursive: true });
    await mkdir(join(root, "src"));
    const before = await snapshotTree(root);
    for (const cwd of [root, join(root, "src"), join(root, "upstairs")]) {
      const io = makeIo(cwd);
      expect(await run(["init"], io)).toBe(1);
      expect(io.stderr).toEqual([HAS_COMPANY]);
      expect(io.stdout).toEqual([]);
    }
    expect(await snapshotTree(root)).toEqual(before);
  });

  it("refuses a project whose company.md is there but broken", async () => {
    const root = await track(tempRepo());
    await mkdir(join(root, "upstairs"));
    await writeFile(join(root, "upstairs/company.md"), "not a company\n");
    const before = await snapshotTree(root);
    const io = makeIo(root);
    expect(await run(["init"], io)).toBe(1);
    expect(io.stderr).toEqual([HAS_COMPANY]);
    expect(await snapshotTree(root)).toEqual(before);
  });

  it("leaves .upstairs/, the machine's sync state, out of git (call 355)", async () => {
    const fresh = await track(tempRepo());
    const io = makeIo(fresh);
    expect(await run(["init"], io)).toBe(0);
    expect(await readFile(join(fresh, ".gitignore"), "utf8")).toBe(".upstairs/\n");
    expect(io.stdout).toContain(copy.init.wrote(".gitignore"));

    // The founder's own lines stay, and the line comes once.
    const own = await track(tempRepo());
    await writeFile(join(own, ".gitignore"), "node_modules\ndist");
    expect(await run(["init"], makeIo(own))).toBe(0);
    expect(await readFile(join(own, ".gitignore"), "utf8")).toBe(
      "node_modules\ndist\n.upstairs/\n",
    );
    const again = makeIo(own);
    expect(await run(["init"], again)).toBe(0);
    expect(await readFile(join(own, ".gitignore"), "utf8")).toBe(
      "node_modules\ndist\n.upstairs/\n",
    );
    expect(again.stdout).not.toContain(copy.init.wrote(".gitignore"));

    // A line that names the folder already counts, with or without its slashes.
    const named = await track(tempRepo());
    await writeFile(join(named, ".gitignore"), "/.upstairs\n");
    expect(await run(["init"], makeIo(named))).toBe(0);
    expect(await readFile(join(named, ".gitignore"), "utf8")).toBe("/.upstairs\n");

    // A .gitignore that is a symlink is left alone.
    const linked = await track(tempRepo());
    await writeFile(join(linked, "elsewhere"), "x\n");
    await symlink(join(linked, "elsewhere"), join(linked, ".gitignore"));
    expect(await run(["init"], makeIo(linked))).toBe(0);
    expect(await readFile(join(linked, "elsewhere"), "utf8")).toBe("x\n");
  });

  it("prints the Codex setup line once when Codex is detected, and writes nothing in the home folder (check 2a)", async () => {
    const root = await track(tempRepo());
    const home = await track(tempDir());
    await mkdir(join(home, ".codex"));
    const before = await snapshotTree(home);
    const io = makeIo(root, { env: { HOME: home } });
    expect(await run(["init"], io)).toBe(0);
    expect(io.stdout.filter((l) => l === copy.setup.codex)).toHaveLength(1);
    expect(io.stdout).not.toContain(copy.setup.claudeCode);
    expect(io.stdout.slice(-3)).toEqual([copy.setup.codex, NEXT, OFFER]);
    expect(await snapshotTree(home)).toEqual(before);
  });

  it("prints the Claude Code line before the Codex line when both are detected", async () => {
    const root = await track(tempRepo());
    await writeFile(join(root, "CLAUDE.md"), "# Ours\n");
    await mkdir(join(root, ".codex"));
    const io = makeIo(root);
    expect(await run(["init"], io)).toBe(0);
    expect(io.stdout.slice(-4)).toEqual([copy.setup.claudeCode, copy.setup.codex, NEXT, OFFER]);
  });

  it("runs twice with the same result", async () => {
    const root = await track(tempRepo());
    expect(await run(["init"], makeIo(root))).toBe(0);
    const first = await snapshotTree(root);
    const io = makeIo(root);
    expect(await run(["init"], io)).toBe(0);
    expect(await snapshotTree(root)).toEqual(first);
    expect(io.stdout).toEqual([copy.init.ready(root), NEXT, OFFER]);
    expect(io.stderr).toEqual([]);
  });

  it("reinstalls a changed skill and rewrites the section on a second run", async () => {
    const root = await track(tempRepo());
    expect(await run(["init"], makeIo(root))).toBe(0);
    const first = await snapshotTree(root);
    await writeFile(join(root, ".agents/skills/writing-rules/SKILL.md"), "changed\n");
    const agents = (await readFile(join(root, "AGENTS.md"), "utf8")).replace("Upstairs", "Down");
    await writeFile(join(root, "AGENTS.md"), agents);
    const io = makeIo(root);
    expect(await run(["init"], io)).toBe(0);
    expect(await snapshotTree(root)).toEqual(first);
    expect(io.stdout).toContain(copy.init.wrote("AGENTS.md"));
    expect(io.stdout).toContain(copy.init.wrote(".agents/skills/writing-rules"));
  });

  it("works from a subfolder", async () => {
    const root = await track(tempRepo());
    await mkdir(join(root, "src/deep"), { recursive: true });
    const io = makeIo(join(root, "src/deep"));
    expect(await run(["init"], io)).toBe(0);
    expect(existsSync(join(root, "upstairs/README.md"))).toBe(true);
    expect(existsSync(join(root, "AGENTS.md"))).toBe(true);
    expect(existsSync(join(root, ".agents/skills/upstairs-interview/SKILL.md"))).toBe(true);
    expect(existsSync(join(root, "src/upstairs"))).toBe(false);
    expect(existsSync(join(root, "src/deep/upstairs"))).toBe(false);
    expect(io.stdout).toContain(copy.init.ready(root));
  });

  it("works from inside upstairs/ before the interview", async () => {
    const root = await track(tempRepo());
    expect(await run(["init"], makeIo(root))).toBe(0);
    const first = await snapshotTree(root);
    expect(await run(["init"], makeIo(join(root, "upstairs")))).toBe(0);
    expect(await snapshotTree(root)).toEqual(first);
  });

  it("sets up the current folder when no project root is found", async () => {
    const dir = await track(tempDir());
    const io = makeIo(dir);
    expect(await run(["init"], io)).toBe(0);
    expect(existsSync(join(dir, "upstairs/README.md"))).toBe(true);
    expect(existsSync(join(dir, "AGENTS.md"))).toBe(true);
    expect(io.stdout.at(-1)).toBe(NEXT);
  });

  it("keeps a README the founder edited", async () => {
    const root = await track(tempRepo());
    expect(await run(["init"], makeIo(root))).toBe(0);
    await writeFile(join(root, "upstairs/README.md"), "My notes on the company.\n");
    const io = makeIo(root);
    expect(await run(["init"], io)).toBe(0);
    expect(await readFile(join(root, "upstairs/README.md"), "utf8")).toBe(
      "My notes on the company.\n",
    );
    expect(io.stderr).toEqual([]);
  });

  it("never writes through a README symlink", async () => {
    const root = await track(tempRepo());
    const outside = await track(tempDir());
    await mkdir(join(root, "upstairs"));
    await symlink(join(outside, "notes.md"), join(root, "upstairs/README.md"));
    expect(await run(["init"], makeIo(root))).toBe(0);
    expect(existsSync(join(outside, "notes.md"))).toBe(false);
    expect(await snapshotTree(outside)).toEqual({});
  });

  it("keeps the founder's AGENTS.md text and adds the section", async () => {
    const root = await track(tempRepo());
    const own = "# Our rules\n\nWrite tests first.\n";
    await writeFile(join(root, "AGENTS.md"), own);
    expect(await run(["init"], makeIo(root))).toBe(0);
    expect(await readFile(join(root, "AGENTS.md"), "utf8")).toBe(`${own}\n${agentsSection({})}\n`);
  });

  it("refuses an upstairs that is a file", async () => {
    const root = await track(tempRepo());
    await writeFile(join(root, "upstairs"), "a file\n");
    const before = await snapshotTree(root);
    const io = makeIo(root);
    expect(await run(["init"], io)).toBe(1);
    expect(io.stderr).toEqual([copy.init.notAFolder(join(root, "upstairs"))]);
    expect(io.stdout).toEqual([]);
    expect(await snapshotTree(root)).toEqual(before);
  });

  it("refuses an upstairs that is a symlink", async () => {
    const root = await track(tempRepo());
    const elsewhere = await track(tempDir());
    await symlink(elsewhere, join(root, "upstairs"));
    const before = await snapshotTree(root);
    const io = makeIo(root);
    expect(await run(["init"], io)).toBe(1);
    expect(io.stderr).toEqual([copy.init.notAFolder(join(root, "upstairs"))]);
    expect(await snapshotTree(root)).toEqual(before);
    expect(await snapshotTree(elsewhere)).toEqual({});
  });

  it("refuses an upstairs that is a project of its own", async () => {
    const root = await track(tempDir());
    await mkdir(join(root, "upstairs/.git"), { recursive: true });
    const before = await snapshotTree(root);
    const io = makeIo(root);
    expect(await run(["init"], io)).toBe(1);
    expect(io.stderr).toEqual([copy.init.checkout(join(root, "upstairs"))]);
    expect(await snapshotTree(root)).toEqual(before);
  });

  it("writes nothing when the AGENTS.md section is broken", async () => {
    const root = await track(tempRepo());
    await writeFile(join(root, "AGENTS.md"), `# Ours\n\n${BEGIN}\nhalf a section\n`);
    const before = await snapshotTree(root);
    const io = makeIo(root);
    expect(await run(["init"], io)).toBe(1);
    expect(io.stderr).toEqual([BROKEN]);
    expect(io.stdout).toEqual([]);
    expect(await snapshotTree(root)).toEqual(before);
  });

  it("writes nothing when a file in upstairs/ has issues", async () => {
    const root = await track(tempRepo());
    await mkdir(join(root, "upstairs"));
    await writeFile(join(root, "upstairs/plan.md"), "not a plan\n");
    const before = await snapshotTree(root);
    const io = makeIo(root);
    expect(await run(["init"], io)).toBe(1);
    expect(io.stderr[0]).toBe(copy.folderIssues);
    expect(io.stderr.length).toBeGreaterThan(1);
    for (const line of io.stderr.slice(1)) expect(line).toMatch(/^upstairs\/plan\.md: \S/);
    expect(io.stdout).toEqual([]);
    expect(await snapshotTree(root)).toEqual(before);
  });

  it("leaves the founder's own skill folder alone and still sets up", async () => {
    const root = await track(tempRepo());
    await mkdir(join(root, ".agents/skills/writing-rules"), { recursive: true });
    await writeFile(join(root, ".agents/skills/writing-rules/SKILL.md"), "Our own rules.\n");
    const io = makeIo(root);
    expect(await run(["init"], io)).toBe(0);
    expect(await readFile(join(root, ".agents/skills/writing-rules/SKILL.md"), "utf8")).toBe(
      "Our own rules.\n",
    );
    expect(existsSync(join(root, ".agents/skills/upstairs-interview/SKILL.md"))).toBe(true);
    expect(io.stderr).toEqual([copy.leftAlone(".agents/skills/writing-rules")]);
    expect(io.stdout.slice(-2)).toEqual([NEXT, OFFER]);
  });

  it("leaves an AGENTS.md symlink alone and still sets up", async () => {
    const root = await track(tempRepo());
    const outside = await track(tempDir());
    await writeFile(join(outside, "rules.md"), "Shared rules.\n");
    await symlink(join(outside, "rules.md"), join(root, "AGENTS.md"));
    const io = makeIo(root);
    expect(await run(["init"], io)).toBe(0);
    expect(await readFile(join(outside, "rules.md"), "utf8")).toBe("Shared rules.\n");
    expect(io.stderr).toEqual([copy.leftAlone("AGENTS.md")]);
    expect(io.stdout.slice(-2)).toEqual([NEXT, OFFER]);
  });

  it("stops when the package lacks a setup skill", async () => {
    const root = await track(tempRepo());
    const partial = await track(tempDir());
    for (const skill of ["upstairs-interview", "upstairs-team-builder"]) {
      await cp(join(SKILLS, skill), join(partial, skill), { recursive: true });
    }
    shipped.dir = partial;
    const io = makeIo(root);
    expect(await run(["init"], io)).toBe(1);
    expect(io.stderr).toEqual([copy.init.missingSkill("writing-rules")]);
    expect(io.stdout).not.toContain(NEXT);
    expect(io.stdout).not.toContain(copy.init.ready(root));
  });

  it("refuses arguments it does not know", async () => {
    const root = await track(tempRepo());
    const cases: [string, string][] = [
      ["extra", copy.unexpectedArgument("init", "extra")],
      ["--force", copy.unknownOption("--force")],
    ];
    for (const [arg, message] of cases) {
      const io = makeIo(root);
      expect(await run(["init", arg], io)).toBe(2);
      expect(io.stderr).toEqual([message, copy.usage]);
    }
    expect(copy.usage).toContain("Run npx upstairs --help");
    expect(await snapshotTree(root)).toEqual({});
  });

  it("asks for --from before a code or a zip file, and never prints the value", async () => {
    const root = await track(tempRepo());
    const hint = "Add --from before the code: npx upstairs init --from <code>";
    const values = [
      "abc123",
      "Xk3-9fQ2zLpW7",
      "x".repeat(64),
      "result.zip",
      "../Downloads/Result.ZIP",
      "my secret.zip",
    ];
    for (const value of values) {
      for (const args of [[value], [value, "extra"]]) {
        const io = makeIo(root);
        expect(await run(["init", ...args], io), value).toBe(2);
        expect(io.stdout, value).toEqual([]);
        expect(io.stderr, value).toEqual([hint]);
        for (const line of io.stderr) expect(line).not.toContain(value);
      }
    }
    expect(await snapshotTree(root)).toEqual({});
  });
});
