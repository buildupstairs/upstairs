import { execFile } from "node:child_process";
import { cp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { tempDir } from "./helpers.ts";

// Week-2 plan, Task 1: the public CLI bundle carries code from the CLI, the public packages core
// and templates, and npm packages only. A file from any other workspace package stops the build.
// The fake private packages here are named "hidden" and "secret".

const exec = promisify(execFile);
const pkgDir = join(import.meta.dirname, "..");

let dir = "";

beforeAll(async () => {
  dir = await tempDir();
});

afterAll(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

/** A fake workspace: `<dir>/<name>/cli` holds build.mjs, its siblings are the packages. */
async function workspace(
  name: string,
  bin: string,
): Promise<{ build(...extra: string[]): Promise<{ code: number; stderr: string }>; cli: string }> {
  const root = join(dir, name);
  const cli = join(root, "cli");
  await mkdir(join(cli, "src"), { recursive: true });
  await mkdir(join(cli, "skills"));
  await mkdir(join(cli, "node_modules"));
  await cp(join(pkgDir, "build.mjs"), join(cli, "build.mjs"));
  await symlink(join(pkgDir, "node_modules", "esbuild"), join(cli, "node_modules", "esbuild"));
  await writeFile(join(cli, "package.json"), '{ "name": "fake", "version": "1.2.3" }\n');
  for (const pkg of ["core", "templates", "hidden", "secret"]) {
    await mkdir(join(root, pkg, "src"), { recursive: true });
    await writeFile(join(root, pkg, "src", "index.ts"), `export const name = "${pkg}";\n`);
    await writeFile(
      join(root, pkg, "package.json"),
      `{ "name": "@upstairs/${pkg}", "private": true }\n`,
    );
  }
  await writeFile(join(cli, "src", "bin.ts"), bin);
  return {
    cli,
    build: async (...extra: string[]) => {
      const args = [
        join(cli, "build.mjs"),
        join(cli, "dist"),
        "--skills",
        join(cli, "skills"),
        ...extra,
      ];
      try {
        const { stderr } = await exec(process.execPath, args, { cwd: cli });
        return { code: 0, stderr };
      } catch (error) {
        const e = error as { code: number; stderr: string };
        return { code: e.code, stderr: e.stderr };
      }
    },
  };
}

describe("the public bundle", () => {
  it("takes code from core and templates", async () => {
    const { build, cli } = await workspace(
      "public",
      'import { name as a } from "../../core/src/index.ts";\nimport { name as b } from "../../templates/src/index.ts";\nconsole.log(a, b);\n',
    );
    expect(await build()).toEqual({ code: 0, stderr: "" });
    expect(await readFile(join(cli, "dist", "cli.js"), "utf8")).toContain('"templates"');
  });

  it("reads a nested package.json without a name as part of the package around it", async () => {
    const { build } = await workspace(
      "nameless",
      'import { name } from "../../hidden/src/nested/index.ts";\nconsole.log(name);\n',
    );
    const nested = join(dir, "nameless", "hidden", "src", "nested");
    await mkdir(nested, { recursive: true });
    await writeFile(join(nested, "package.json"), '{ "type": "module" }\n');
    await writeFile(join(nested, "index.ts"), 'export const name = "nested";\n');
    expect(await build()).toEqual({
      code: 1,
      stderr:
        "The build stopped: dist/cli.js would carry hidden/src/nested/index.ts from the private package @upstairs/hidden. Only the CLI, core, templates and npm packages go into the public bundle.\n",
    });
  });

  it("follows a symlinked private package to its own folder", async () => {
    const { build, cli } = await workspace(
      "linked",
      'import { name } from "@upstairs/hidden";\nconsole.log(name);\n',
    );
    await mkdir(join(cli, "node_modules", "@upstairs"), { recursive: true });
    await writeFile(
      join(dir, "linked", "hidden", "package.json"),
      '{ "name": "@upstairs/hidden", "private": true, "main": "src/index.ts" }\n',
    );
    await symlink(join(dir, "linked", "hidden"), join(cli, "node_modules", "@upstairs", "hidden"));
    expect(await build()).toMatchObject({ code: 1 });
  });

  for (const pkg of ["hidden", "secret"]) {
    it(`stops the build for code from ${pkg} and leaves no bundle`, async () => {
      const { build, cli } = await workspace(
        `private-${pkg}`,
        `import { name } from "../../${pkg}/src/index.ts";\nconsole.log(name);\n`,
      );
      expect(await build()).toEqual({
        code: 1,
        stderr: `The build stopped: dist/cli.js would carry ${pkg}/src/index.ts from the private package @upstairs/${pkg}. Only the CLI, core, templates and npm packages go into the public bundle.\n`,
      });
      await expect(readFile(join(cli, "dist", "cli.js"))).rejects.toThrow();
    });
  }

  it("refuses a release build where release-gate.mjs is missing, as in the public repository", async () => {
    const { build, cli } = await workspace("no-gate", 'console.log("hi");\n');
    expect(await build("--release")).toEqual({
      code: 2,
      stderr:
        "The release build runs only in the maintainers' repository: release-gate.mjs is not here.\n",
    });
    await expect(readFile(join(cli, "dist", "cli.js"))).rejects.toThrow();
  });
});
