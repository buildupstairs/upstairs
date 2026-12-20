import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { skillsDir } from "../src/io.ts";
import { findRoot } from "../src/root.ts";
import { tempDir, tempRepo } from "./helpers.ts";

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

async function track(dir: Promise<string>): Promise<string> {
  const d = await dir;
  dirs.push(d);
  return d;
}

describe("findRoot", () => {
  it("finds the folder with .git", async () => {
    const repo = await track(tempRepo());
    await mkdir(join(repo, "src", "deep"), { recursive: true });
    expect(await findRoot(join(repo, "src", "deep"))).toBe(repo);
  });

  it("finds the root from the root itself", async () => {
    const repo = await track(tempRepo());
    expect(await findRoot(repo)).toBe(repo);
  });

  it("prefers an upstairs folder over a nearer .git", async () => {
    const repo = await track(tempDir());
    await mkdir(join(repo, "upstairs"));
    await writeFile(join(repo, "upstairs", "company.md"), "---\nname: Lumen\n---\n");
    await mkdir(join(repo, "sub", ".git"), { recursive: true });
    await mkdir(join(repo, "sub", "x"), { recursive: true });
    expect(await findRoot(join(repo, "sub", "x"))).toBe(repo);
  });

  it("takes an upstairs folder above the nearest .git only when it holds company.md", async () => {
    const parent = await track(tempDir());
    await mkdir(join(parent, "upstairs"));
    await mkdir(join(parent, "newapp", ".git"), { recursive: true });
    await mkdir(join(parent, "newapp", "src"));
    expect(await findRoot(join(parent, "newapp"))).toBe(join(parent, "newapp"));
    expect(await findRoot(join(parent, "newapp", "src"))).toBe(join(parent, "newapp"));
    // A company.md that is a folder does not count either.
    await mkdir(join(parent, "upstairs", "company.md"));
    expect(await findRoot(join(parent, "newapp"))).toBe(join(parent, "newapp"));
  });

  it("keeps an upstairs folder without company.md at the nearest .git", async () => {
    const repo = await track(tempRepo());
    await mkdir(join(repo, "upstairs"));
    await mkdir(join(repo, "src"));
    expect(await findRoot(join(repo, "src"))).toBe(repo);
    // Below the .git, too: a monorepo app with its own upstairs/ folder.
    await mkdir(join(repo, "apps", "web", "upstairs"), { recursive: true });
    expect(await findRoot(join(repo, "apps", "web"))).toBe(join(repo, "apps", "web"));
  });

  it("finds the nearest upstairs folder", async () => {
    const repo = await track(tempRepo());
    await mkdir(join(repo, "upstairs"));
    await mkdir(join(repo, "apps", "web", "upstairs"), { recursive: true });
    await mkdir(join(repo, "apps", "web", "src"), { recursive: true });
    expect(await findRoot(join(repo, "apps", "web", "src"))).toBe(join(repo, "apps", "web"));
  });

  it("counts a .git file, as in a worktree", async () => {
    const repo = await track(tempDir());
    await writeFile(join(repo, ".git"), "gitdir: /elsewhere/.git/worktrees/x\n");
    await mkdir(join(repo, "lib"));
    expect(await findRoot(join(repo, "lib"))).toBe(repo);
  });

  it("ignores a file named upstairs", async () => {
    const repo = await track(tempRepo());
    await mkdir(join(repo, "bin"));
    await writeFile(join(repo, "bin", "upstairs"), "#!/bin/sh\n");
    expect(await findRoot(join(repo, "bin"))).toBe(repo);
  });

  it("works from a relative start", async () => {
    const repo = await track(tempRepo());
    await mkdir(join(repo, "src"));
    const back = process.cwd();
    process.chdir(repo);
    try {
      expect(await findRoot("src")).toBe(repo);
    } finally {
      process.chdir(back);
    }
  });

  it("finds the root from inside the upstairs folder", async () => {
    const dir = await track(tempDir());
    await mkdir(join(dir, "upstairs", "memory"), { recursive: true });
    await writeFile(join(dir, "upstairs", "company.md"), "---\nname: Lumen\n---\n");
    expect(await findRoot(join(dir, "upstairs", "memory"))).toBe(dir);
  });

  it("treats a checkout named upstairs as a project, not as a company folder", async () => {
    const parent = await track(tempDir());
    await mkdir(join(parent, "upstairs", ".git"), { recursive: true });
    await mkdir(join(parent, "upstairs", "src"));
    expect(await findRoot(join(parent, "upstairs", "src"))).toBe(join(parent, "upstairs"));
  });

  it("skips a checkout named upstairs next to the project", async () => {
    const home = await track(tempDir());
    await mkdir(join(home, "upstairs", ".git"), { recursive: true });
    await mkdir(join(home, "shop", ".git"), { recursive: true });
    expect(await findRoot(join(home, "shop"))).toBe(join(home, "shop"));
  });

  it("does not take a project folder named upstairs for a company folder", async () => {
    const parent = await track(tempDir());
    await mkdir(join(parent, "upstairs", "src"), { recursive: true });
    expect(await findRoot(join(parent, "upstairs", "src"))).toBeUndefined();
  });

  it("gives undefined without upstairs or .git", async () => {
    const dir = await track(tempDir());
    await mkdir(join(dir, "a", "b"), { recursive: true });
    expect(await findRoot(join(dir, "a", "b"))).toBeUndefined();
  });
});

describe("skillsDir", () => {
  it("points at packages/skills when running from source", () => {
    expect(existsSync(join(skillsDir(), "writing-rules", "SKILL.md"))).toBe(true);
  });
});
