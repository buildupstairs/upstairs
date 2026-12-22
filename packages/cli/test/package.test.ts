import { execFile } from "node:child_process";
import { cp, mkdir, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import pkg from "../package.json" with { type: "json" };
import { copy } from "../src/copy.ts";
import { tempDir } from "./helpers.ts";

const exec = promisify(execFile);
const pkgDir = join(import.meta.dirname, "..");
/** The license texts of packages that came inside the files of another package. */
const KEPT = join(pkgDir, "notices");

// Principle 10: no vendor names on the npm page, but for its setup lines.
const VENDORS =
  /\b(claude|anthropic|openai|chatgpt|gpt|codex|cursor|copilot|github|windsurf|gemini|vercel|supabase|clerk|stripe|resend)\b/i;
const SETUP_HEADING = "## Connect your AI tools\n";

/** The README without its setup section, and the setup section (principle 10: setup text names products). */
function sections(text: string): { npmPage: string; setup: string } {
  const start = text.indexOf(SETUP_HEADING);
  if (start === -1) return { npmPage: text, setup: "" };
  const next = text.indexOf("\n## ", start + SETUP_HEADING.length);
  const end = next === -1 ? text.length : next + 1;
  return { npmPage: text.slice(0, start) + text.slice(end), setup: text.slice(start, end) };
}

describe("the npm package", () => {
  it("never takes a version npm has seen: 0.1.0 was published under this name in 2024 and withdrawn", () => {
    // npm refuses any version once used, even after an unpublish (registry time: 2024-07-02).
    expect(["0.0.0-stage", "0.0.1", "0.1.0"]).not.toContain(pkg.version);
    expect(pkg.version).toBe("0.1.2");
  });

  it("has the publishing basics", () => {
    expect(pkg.name).toBe("upstairs");
    expect(pkg.license).toBe("MIT");
    // zlib.crc32 exists in Node 20.15+ and 22.2+, not in 21 or 22.0 to 22.1.
    expect(pkg.engines).toEqual({ node: "^20.15.0 || >=22.2.0" });
    expect(pkg.files).toEqual(["dist"]);
    // The release build refuses a skill without a current passing eval result.
    expect(pkg.scripts.prepack).toBe("node build.mjs --release");
    expect(pkg.scripts.build).toBe("node build.mjs");
    expect(pkg.keywords.length).toBeGreaterThan(0);
    // The public repo (week-2 Task 1; the founder left the name to Claude, 2026-12-19), the same
    // name as the npm account that holds `upstairs`.
    expect(pkg.repository).toEqual({
      type: "git",
      url: "git+https://github.com/buildupstairs/upstairs.git",
      directory: "packages/cli",
    });
    expect(pkg.homepage).toBe("https://buildupstairs.com");
    expect(pkg.bugs).toEqual({ url: "https://github.com/buildupstairs/upstairs/issues" });
    expect(Object.hasOwn(pkg, "dependencies")).toBe(false);
  });

  it("names only the public workspace packages, as npm publishes package.json whole (spec 12)", () => {
    const workspace = Object.keys(pkg.devDependencies).filter((n) => n.startsWith("@upstairs/"));
    expect(workspace.sort()).toEqual(["@upstairs/core", "@upstairs/templates"]);
  });

  it("ships an MIT license", async () => {
    const text = await readFile(join(pkgDir, "LICENSE"), "utf8");
    expect(text.startsWith("MIT License\n\nCopyright (c) 2026 Upstairs\n")).toBe(true);
    expect(text).toContain('THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND');
  });

  it("has a README that names every command and no vendor", async () => {
    const text = await readFile(join(pkgDir, "README.md"), "utf8");
    expect(text.startsWith("# upstairs\n")).toBe(true);
    for (const command of [
      "npx upstairs init",
      "npx upstairs init --from <code|file.zip>",
      "npx upstairs team",
      "npx upstairs status",
      "npx upstairs doctor",
      "npx upstairs mcp [--root <folder>]",
      "npx upstairs desk",
      "npx upstairs desk undo",
      "npx upstairs parked",
      "npx upstairs decide --rule <file> '<text>'",
    ]) {
      expect(text, command).toContain(command);
    }
    expect(text).toContain("Node 20.15 to 20.x, or 22.2 and later");
    expect(sections(text).npmPage).not.toMatch(VENDORS);
    expect(text).not.toContain("—");
    expect(text).not.toMatch(/\b(just|really|simply)\b/i);
  });

  it("has a setup section with the lines of mcp --help, and names products only there", async () => {
    const { setup } = sections(await readFile(join(pkgDir, "README.md"), "utf8"));
    const lines = copy.mcp.help.filter((l) => l.startsWith("  ")).map((l) => l.slice(2));
    expect(lines).toHaveLength(3);
    for (const line of lines) expect(setup, line).toContain(`\n${line}\n`);
    let rest = setup;
    for (const line of lines) rest = rest.replace(line, "");
    expect(rest).not.toMatch(VENDORS);
    expect(setup).toContain(
      "`UPSTAIRS_MCP_TRACE=<file>` writes one line per tool call, without content, for tests.",
    );
  });

  it("packs only dist/, package.json, the README and the license", async () => {
    const { stdout } = await exec("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
      cwd: pkgDir,
    });
    const [packed] = JSON.parse(stdout) as [{ files: { path: string }[] }];
    const paths = packed.files.map((f) => f.path);
    expect(paths).toEqual(expect.arrayContaining(["package.json", "README.md", "LICENSE"]));
    for (const path of paths) {
      expect(
        ["package.json", "README.md", "LICENSE"].includes(path) || path.startsWith("dist/"),
        path,
      ).toBe(true);
    }
  });
});

describe("the third-party notices", () => {
  // A package of its own, built fresh, so the test never reads a stale dist/.
  let dir = "";
  let notices = "";

  beforeAll(async () => {
    dir = await tempDir();
    for (const name of ["package.json", "README.md", "LICENSE"]) {
      await cp(join(pkgDir, name), join(dir, name));
    }
    await exec(process.execPath, [join(pkgDir, "build.mjs"), join(dir, "dist")], { cwd: pkgDir });
    notices = await readFile(join(dir, "dist/THIRD-PARTY-NOTICES.txt"), "utf8");
  }, 60_000);

  afterAll(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it("ship in the package", async () => {
    const { stdout } = await exec("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
      cwd: dir,
    });
    const [packed] = JSON.parse(stdout) as [{ files: { path: string }[] }];
    expect(packed.files.map((f) => f.path)).toContain("dist/THIRD-PARTY-NOTICES.txt");
  });

  it("name each bundled package with its version, license and license text", () => {
    expect(notices).toContain("\n@modelcontextprotocol/server 2.4.0\nLicense: Apache-2.0\n");
    expect(notices).toContain("Apache-2.0");
    expect(notices).toContain(
      "Apache License\n                           Version 2.0, January 2004",
    );
    // fflate is not here: only the tests use it.
    for (const name of [
      "@modelcontextprotocol/server",
      "@modelcontextprotocol/core",
      "zod",
      "yaml",
    ]) {
      const escaped = name.replace(/[/.]/g, "\\$&");
      expect(notices, name).toMatch(
        new RegExp(`\\n${escaped} \\d+\\.\\d+\\.\\d+\\nLicense: \\S+\\n`),
      );
    }
    // The workspace packages are upstairs' own code, under its own license.
    expect(notices).not.toMatch(/@upstairs\//);
  });

  it("name the packages the SDK bundled into its own files, with the texts kept in notices/", async () => {
    // Copied on purpose: the source maps of the SDK 2.4.0 files in the bundle name these.
    const inside: [string, string, string][] = [
      ["ajv", "8.18.0", "MIT"],
      ["ajv-formats", "3.0.1", "MIT"],
      ["content-type", "1.0.5", "MIT"],
      ["fast-deep-equal", "3.1.3", "MIT"],
      ["fast-uri", "3.1.8", "BSD-3-Clause"],
      ["json-schema-traverse", "1.0.0", "MIT"],
    ];
    for (const [name, version, license] of inside) {
      const text = (await readFile(join(KEPT, `${name}@${version}.txt`), "utf8")).trim();
      expect(notices, name).toContain(
        `\n${name} ${version}\nLicense: ${license}\nBundled in: @modelcontextprotocol/server 2.4.0\n\n${text}\n`,
      );
    }
    expect(notices).toContain("Copyright (c) 2021-present The Fastify team");
    const ids = [...notices.matchAll(/\n(\S+) (\d+\.\d+\.\d+)\nLicense: /g)].map(
      (m) => `${m[1]} ${m[2]}`,
    );
    expect(ids).toHaveLength(4 + inside.length);
  });

  it("keep one license text for each entry of notices/licenses.json, each in use", async () => {
    const licenses = z
      .record(z.string(), z.string())
      .parse(JSON.parse(await readFile(join(KEPT, "licenses.json"), "utf8")));
    const texts = (await readdir(KEPT)).filter((n) => n !== "licenses.json").sort();
    expect(texts).toEqual(
      Object.keys(licenses)
        .map((id) => `${id.replace("/", "+")}.txt`)
        .sort(),
    );
    for (const [id, license] of Object.entries(licenses)) {
      const at = id.lastIndexOf("@");
      expect(notices, id).toContain(
        `\n${id.slice(0, at)} ${id.slice(at + 1)}\nLicense: ${license}\n`,
      );
    }
  });

  /**
   * A package of its own with build.mjs and one dependency, @acme/greeting
   * 0.4.0, so the test controls what the bundle holds.
   */
  async function fakeCli(name: string): Promise<{
    fake: string;
    dep: string;
    manifest(license?: string): Promise<void>;
    build(): Promise<{ code: number; stderr: string }>;
    notices(): Promise<string>;
  }> {
    const fake = join(dir, name);
    const dep = join(fake, "node_modules", "@acme", "greeting");
    await mkdir(join(fake, "src"), { recursive: true });
    await mkdir(join(fake, "skills"));
    await mkdir(dep, { recursive: true });
    await cp(join(pkgDir, "build.mjs"), join(fake, "build.mjs"));
    await symlink(join(pkgDir, "node_modules", "esbuild"), join(fake, "node_modules", "esbuild"));
    await writeFile(join(fake, "package.json"), '{ "name": "fake", "version": "1.2.3" }\n');
    await writeFile(
      join(fake, "src", "bin.ts"),
      'import { greeting } from "@acme/greeting";\nconsole.log(greeting);\n',
    );
    await writeFile(join(dep, "index.js"), 'export const greeting = "hello";\n');
    return {
      fake,
      dep,
      manifest: (license) =>
        writeFile(
          join(dep, "package.json"),
          JSON.stringify({ name: "@acme/greeting", version: "0.4.0", type: "module", license }),
        ),
      build: async () => {
        const args = [
          join(fake, "build.mjs"),
          join(fake, "dist"),
          "--skills",
          join(fake, "skills"),
        ];
        try {
          const { stderr } = await exec(process.execPath, args, { cwd: fake });
          return { code: 0, stderr };
        } catch (error) {
          const e = error as { code: number; stderr: string };
          return { code: e.code, stderr: e.stderr };
        }
      },
      notices: () => readFile(join(fake, "dist", "THIRD-PARTY-NOTICES.txt"), "utf8"),
    };
  }

  const HEAD = [
    "Third-party notices for upstairs 1.2.3",
    "",
    "dist/cli.js holds code from the packages below. Each package comes with its name, version, license and license text. A package that came inside the files of another package names that package under Bundled in.",
    "",
    "-".repeat(80),
    "",
  ];

  it("stop the build for a bundled package without a license or a license file", async () => {
    const { dep, manifest, build, notices: built } = await fakeCli("fake-license");
    await manifest(undefined);
    expect(await build()).toEqual({
      code: 1,
      stderr: `The build stopped: @acme/greeting 0.4.0 names no license in ${join(dep, "package.json")}.\n`,
    });
    await manifest("MIT");
    expect(await build()).toEqual({
      code: 1,
      stderr: `The build stopped: @acme/greeting 0.4.0 has no license file in ${dep}.\n`,
    });
    await writeFile(join(dep, "LICENSE.md"), "MIT License\n\nCopyright (c) 2026 Acme\n");
    expect(await build()).toEqual({ code: 0, stderr: "" });
    expect(await built()).toBe(
      [
        ...HEAD,
        "@acme/greeting 0.4.0",
        "License: MIT",
        "",
        "MIT License",
        "",
        "Copyright (c) 2026 Acme",
        "",
      ].join("\n"),
    );
  });

  it("take COPYING and LICENSE-MIT as license files, and carry a NOTICE file", async () => {
    const { dep, manifest, build, notices: built } = await fakeCli("fake-notice");
    await manifest("Apache-2.0");
    const entry = (...text: string[]): string =>
      [...HEAD, "@acme/greeting 0.4.0", "License: Apache-2.0", "", ...text, ""].join("\n");

    await writeFile(join(dep, "COPYING"), "Copying text\n");
    expect(await build()).toEqual({ code: 0, stderr: "" });
    expect(await built()).toBe(entry("Copying text"));
    await rm(join(dep, "COPYING"));

    await writeFile(join(dep, "LICENSE-MIT"), "MIT text\n");
    expect(await build()).toEqual({ code: 0, stderr: "" });
    expect(await built()).toBe(entry("MIT text"));
    await rm(join(dep, "LICENSE-MIT"));

    // Apache-2.0 4(d): the NOTICE goes with the copy, after the license.
    await writeFile(join(dep, "LICENSE"), "Apache License text\n");
    await writeFile(join(dep, "NOTICE.txt"), "Acme Greeting\nCopyright 2026 Acme\n");
    expect(await build()).toEqual({ code: 0, stderr: "" });
    expect(await built()).toBe(
      entry("Apache License text", "", "Acme Greeting", "Copyright 2026 Acme"),
    );
  });

  it("stop the build for code a package bundled from another without a kept license text", async () => {
    const { fake, dep, manifest, build, notices: built } = await fakeCli("fake-inside");
    await manifest("MIT");
    await writeFile(join(dep, "LICENSE"), "Acme license\n");
    const map = (sources: string[]): Promise<void> =>
      writeFile(join(dep, "index.js.map"), JSON.stringify({ version: 3, sources, mappings: "" }));
    await writeFile(
      join(dep, "index.js"),
      'export const greeting = "hello";\n//# sourceMappingURL=index.js.map\n',
    );

    // The map is named but not there: nothing tells what the file carries.
    expect(await build()).toEqual({
      code: 1,
      stderr: `The build stopped: ${join(dep, "index.js")} names the source map ${join(dep, "index.js.map")}, which is not there.\n`,
    });

    await map(["../src/greeting.ts", "../../node_modules/left-pad/index.js"]);
    expect(await build()).toEqual({
      code: 1,
      stderr: `The build stopped: ${join(dep, "index.js.map")} names ../../node_modules/left-pad/index.js, and build.mjs cannot tell its package and version.\n`,
    });

    const leftPad = "../../node_modules/.pnpm/left-pad@1.3.0/node_modules/left-pad/index.js";
    const scoped =
      "../../node_modules/.pnpm/@acme+pad@2.0.1_left-pad@1.3.0/node_modules/@acme/pad/lib/pad.js";
    await map(["../src/greeting.ts", leftPad, scoped]);
    expect(await build()).toEqual({
      code: 1,
      stderr:
        "The build stopped: @acme/greeting 0.4.0 bundles @acme/pad 2.0.1, and notices/ has no license text for it. Copy the license text of the published package to notices/@acme+pad@2.0.1.txt and name its license in notices/licenses.json.\n",
    });

    await mkdir(join(fake, "notices"));
    await writeFile(join(fake, "notices", "@acme+pad@2.0.1.txt"), "Pad license\n");
    await writeFile(join(fake, "notices", "left-pad@1.3.0.txt"), "WTFPL text\n");
    await writeFile(
      join(fake, "notices", "licenses.json"),
      JSON.stringify({ "@acme/pad@2.0.1": "ISC" }),
    );
    expect((await build()).stderr).toBe(
      "The build stopped: @acme/greeting 0.4.0 bundles left-pad 1.3.0, and notices/ has no license text for it. Copy the license text of the published package to notices/left-pad@1.3.0.txt and name its license in notices/licenses.json.\n",
    );

    await writeFile(
      join(fake, "notices", "licenses.json"),
      JSON.stringify({ "@acme/pad@2.0.1": "ISC", "left-pad@1.3.0": "WTFPL" }),
    );
    expect(await build()).toEqual({ code: 0, stderr: "" });
    const rule = ["", "-".repeat(80), ""];
    expect(await built()).toBe(
      [
        ...HEAD,
        "@acme/greeting 0.4.0",
        "License: MIT",
        "",
        "Acme license",
        ...rule,
        "@acme/pad 2.0.1",
        "License: ISC",
        "Bundled in: @acme/greeting 0.4.0",
        "",
        "Pad license",
        ...rule,
        "left-pad 1.3.0",
        "License: WTFPL",
        "Bundled in: @acme/greeting 0.4.0",
        "",
        "WTFPL text",
        "",
      ].join("\n"),
    );
  });
});
