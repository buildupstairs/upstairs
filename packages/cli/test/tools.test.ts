import { chmod, mkdir, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { copy } from "../src/copy.ts";
import { agentsSection } from "../src/generate.ts";
import { detectTools, planReach, setupLines } from "../src/tools.ts";
import { makeIo, tempDir } from "./helpers.ts";

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

async function track(dir: Promise<string>): Promise<string> {
  const d = await dir;
  dirs.push(d);
  return d;
}

/** A folder on PATH that holds an executable named `name`. */
async function binWith(name: string): Promise<string> {
  const bin = await track(tempDir());
  await writeFile(join(bin, name), "#!/bin/sh\n");
  await chmod(join(bin, name), 0o755);
  return bin;
}

describe("detectTools (P2c, decision 759)", () => {
  it("detects nothing in a plain project with no home and no PATH", async () => {
    const root = await track(tempDir());
    expect(await detectTools(root, makeIo(root).env)).toEqual({ claudeCode: false, codex: false });
  });

  it("detects Codex when codex is on PATH", async () => {
    const root = await track(tempDir());
    const empty = await track(tempDir());
    const bin = await binWith("codex");
    const env = { PATH: [empty, bin].join(delimiter) };
    expect((await detectTools(root, env)).codex).toBe(true);
  });

  it("follows a link on PATH, as npm and Homebrew install codex, and ignores a broken one", async () => {
    const root = await track(tempDir());
    const real = await binWith("codex.js");
    const bin = await track(tempDir());
    await symlink(join(real, "codex.js"), join(bin, "codex"));
    expect((await detectTools(root, { PATH: bin })).codex).toBe(true);
    const broken = await track(tempDir());
    await symlink(join(real, "gone.js"), join(broken, "codex"));
    expect((await detectTools(root, { PATH: broken })).codex).toBe(false);
  });

  it("does not take a folder named codex on PATH for Codex", async () => {
    const root = await track(tempDir());
    const bin = await track(tempDir());
    await mkdir(join(bin, "codex"));
    expect((await detectTools(root, { PATH: bin })).codex).toBe(false);
  });

  it("detects Codex by ~/.codex/", async () => {
    const root = await track(tempDir());
    const home = await track(tempDir());
    await mkdir(join(home, ".codex"));
    expect((await detectTools(root, { HOME: home })).codex).toBe(true);
  });

  it("detects Codex by the folder CODEX_HOME names, and not by a CODEX_HOME that is missing", async () => {
    const root = await track(tempDir());
    const codexHome = await track(tempDir());
    expect((await detectTools(root, { CODEX_HOME: codexHome })).codex).toBe(true);
    expect((await detectTools(root, { CODEX_HOME: join(codexHome, "gone") })).codex).toBe(false);
  });

  it("detects Codex by a project .codex/ folder", async () => {
    const root = await track(tempDir());
    await mkdir(join(root, ".codex"));
    expect((await detectTools(root, {})).codex).toBe(true);
  });

  it("detects Claude Code by the project's own rule (.claude/, CLAUDE.md)", async () => {
    const root = await track(tempDir());
    await writeFile(join(root, "CLAUDE.md"), "# Ours\n");
    expect(await detectTools(root, {})).toEqual({ claudeCode: true, codex: false });
  });

  it("only looks: it writes nothing in the home folder or the project", async () => {
    const root = await track(tempDir());
    const home = await track(tempDir());
    await mkdir(join(home, ".codex"));
    await detectTools(root, { HOME: home });
    expect(await readdir(join(home, ".codex"))).toEqual([]);
    expect(await readdir(root)).toEqual([]);
  });
});

describe("setupLines", () => {
  it("prints one line per detected tool, Claude Code first, and none when nothing is detected", () => {
    expect(setupLines({ claudeCode: false, codex: false })).toEqual([]);
    expect(setupLines({ claudeCode: true, codex: false })).toEqual([copy.setup.claudeCode]);
    expect(setupLines({ claudeCode: false, codex: true })).toEqual([copy.setup.codex]);
    expect(setupLines({ claudeCode: true, codex: true })).toEqual([
      copy.setup.claudeCode,
      copy.setup.codex,
    ]);
  });

  it("names the command each tool runs once (setup text may name products, principle 10)", () => {
    expect(copy.setup.claudeCode).toBe(
      "Connect Claude Code once: claude mcp add upstairs -- npx -y upstairs mcp",
    );
    expect(copy.setup.codex).toBe(
      "Connect Codex once: codex mcp add upstairs -- npx -y upstairs mcp",
    );
  });
});

describe("planReach (week-2 plan, Task 3)", () => {
  /** The section a project in setup state gets, and a project with it in AGENTS.md. */
  const SECTION = agentsSection({});

  async function project(agents: string | null = `# Ours\n\n${SECTION}\n`): Promise<string> {
    const root = await track(tempDir());
    if (agents !== null) await writeFile(join(root, "AGENTS.md"), agents);
    return root;
  }

  it("finds no section when AGENTS.md is missing or has none", async () => {
    expect(await planReach(await project(null), {}, SECTION)).toEqual({ kind: "noSection" });
    expect(await planReach(await project("# Ours\n"), {}, SECTION)).toEqual({ kind: "noSection" });
  });

  it("cannot read a folder at AGENTS.md or a broken section", async () => {
    const folder = await project(null);
    await mkdir(join(folder, "AGENTS.md"));
    expect(await planReach(folder, {}, SECTION)).toEqual({ kind: "unreadable" });
    const broken = await project("<!-- upstairs:begin -->\n# no end\n");
    expect(await planReach(broken, {}, SECTION)).toEqual({ kind: "unreadable" });
  });

  it("says the section is stale when it is not the one upstairs would write now", async () => {
    const end = "<!-- upstairs:end -->";
    const root = await project(`${SECTION.replace(end, `An older line\n${end}`)}\n`);
    expect(await planReach(root, {}, SECTION)).toEqual({ kind: "stale" });
  });

  it("names no tool when none is set up here", async () => {
    expect(await planReach(await project(), {}, SECTION)).toEqual({
      kind: "current",
      readers: [],
      blocked: [],
    });
  });

  it("names Claude Code when CLAUDE.md imports AGENTS.md, and Codex when it is detected", async () => {
    const root = await project();
    await writeFile(join(root, "CLAUDE.md"), "@AGENTS.md\n\n# Ours\n");
    await mkdir(join(root, ".codex"));
    expect(await planReach(root, {}, SECTION)).toEqual({
      kind: "current",
      readers: ["claudeCode", "codex"],
      blocked: [],
    });
  });

  it("names Claude Code with .claude/ and no CLAUDE.md: it reads AGENTS.md by itself", async () => {
    const root = await project();
    await mkdir(join(root, ".claude"));
    expect(await planReach(root, {}, SECTION)).toMatchObject({ readers: ["claudeCode"] });
  });

  it("names .claude/CLAUDE.md that imports ../AGENTS.md", async () => {
    const root = await project();
    await mkdir(join(root, ".claude"));
    await writeFile(join(root, ".claude/CLAUDE.md"), "@../AGENTS.md\n");
    expect(await planReach(root, {}, SECTION)).toMatchObject({ readers: ["claudeCode"] });
  });

  it("blocks Claude Code when CLAUDE.md does not import AGENTS.md", async () => {
    const root = await project();
    await writeFile(join(root, "CLAUDE.md"), "# Ours\n");
    expect(await planReach(root, {}, SECTION)).toEqual({
      kind: "current",
      readers: [],
      blocked: [{ tool: "claudeCode", why: "noImport", path: "CLAUDE.md" }],
    });
  });

  it("blocks Claude Code when CLAUDE.local.md alone lacks the import, and not when it has it", async () => {
    const root = await project();
    await writeFile(join(root, "CLAUDE.local.md"), "# Mine\n");
    expect(await planReach(root, {}, SECTION)).toMatchObject({
      readers: [],
      blocked: [{ tool: "claudeCode", why: "localOnly" }],
    });
    await writeFile(join(root, "CLAUDE.local.md"), "@AGENTS.md\n# Mine\n");
    expect(await planReach(root, {}, SECTION)).toMatchObject({
      readers: ["claudeCode"],
      blocked: [],
    });
  });

  it("cannot tell for a CLAUDE.md that is a link", async () => {
    const root = await project();
    await writeFile(join(root, "elsewhere.md"), "@AGENTS.md\n");
    await symlink(join(root, "elsewhere.md"), join(root, "CLAUDE.md"));
    expect(await planReach(root, {}, SECTION)).toMatchObject({
      readers: [],
      blocked: [{ tool: "claudeCode", why: "unknown", path: "CLAUDE.md" }],
    });
  });

  it("blocks Codex when AGENTS.override.md is next to AGENTS.md (Codex reads that one)", async () => {
    const root = await project();
    await mkdir(join(root, ".codex"));
    await writeFile(join(root, "AGENTS.override.md"), "# Override\n");
    expect(await planReach(root, {}, SECTION)).toEqual({
      kind: "current",
      readers: [],
      blocked: [{ tool: "codex", why: "override" }],
    });
  });

  it("does not count an empty AGENTS.override.md or a folder of that name (Codex skips them)", async () => {
    const root = await project();
    await mkdir(join(root, ".codex"));
    await writeFile(join(root, "AGENTS.override.md"), "");
    expect(await planReach(root, {}, SECTION)).toMatchObject({ readers: ["codex"], blocked: [] });
    await rm(join(root, "AGENTS.override.md"));
    await mkdir(join(root, "AGENTS.override.md"));
    expect(await planReach(root, {}, SECTION)).toMatchObject({ readers: ["codex"], blocked: [] });
  });

  it("leaves Codex out when it is not detected, even with an override", async () => {
    const root = await project();
    await writeFile(join(root, "AGENTS.override.md"), "# Override\n");
    expect(await planReach(root, {}, SECTION)).toEqual({
      kind: "current",
      readers: [],
      blocked: [],
    });
  });

  it("only looks: it writes nothing", async () => {
    const root = await project();
    await writeFile(join(root, "CLAUDE.md"), "# Ours\n");
    await planReach(root, {}, SECTION);
    expect((await readdir(root)).sort()).toEqual(["AGENTS.md", "CLAUDE.md"]);
  });
});
