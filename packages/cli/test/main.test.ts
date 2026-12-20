import { rm } from "node:fs/promises";
import { afterEach, describe, expect, it } from "vitest";
import { copy } from "../src/copy.ts";
import { run } from "../src/main.ts";
import { makeIo, tempRepo } from "./helpers.ts";

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

async function repo(): Promise<string> {
  const dir = await tempRepo();
  dirs.push(dir);
  return dir;
}

describe("run", () => {
  it("prints the version", async () => {
    const io = makeIo(await repo());
    expect(await run(["--version"], io)).toBe(0);
    expect(io.stdout).toEqual(["0.0.0-dev"]);
    expect(io.stderr).toEqual([]);
  });

  it("prints the version for -v", async () => {
    const io = makeIo(await repo());
    expect(await run(["-v"], io)).toBe(0);
    expect(io.stdout).toEqual(["0.0.0-dev"]);
  });

  it("prints help", async () => {
    const io = makeIo(await repo());
    expect(await run(["--help"], io)).toBe(0);
    const text = io.stdout.join("\n");
    for (const name of ["init", "init --from", "team", "status", "doctor", "mcp"]) {
      expect(text).toMatch(new RegExp(`^  ${name} `, "m"));
    }
    expect(io.stderr).toEqual([]);
  });

  it("prints help for -h, help and no command", async () => {
    for (const argv of [["-h"], ["help"], []]) {
      const io = makeIo(await repo());
      expect(await run(argv, io)).toBe(0);
      expect(io.stdout.join("\n")).toContain("doctor");
    }
  });

  it("refuses an unknown command", async () => {
    const io = makeIo(await repo());
    expect(await run(["deploy"], io)).toBe(2);
    expect(io.stdout).toEqual([]);
    expect(io.stderr.join("\n")).toContain(copy.usage);
    expect(io.stderr.join("\n")).toContain("deploy");
  });

  it("refuses an unknown option", async () => {
    const io = makeIo(await repo());
    expect(await run(["--verbose"], io)).toBe(2);
    expect(io.stderr.join("\n")).toContain(copy.usage);
  });

  it("runs sync, which asks a device that is not signed in to sign in first", async () => {
    const io = makeIo(await repo(), { env: { XDG_CONFIG_HOME: await repo() } });
    expect(await run(["sync"], io)).toBe(1);
    expect(io.stderr).toEqual([copy.sync.signedOut("buildupstairs.com")]);
  });

  it("reports an unexpected error in one line and exits 1", async () => {
    const base = makeIo(await repo());
    const io = Object.defineProperty({ ...base }, "cwd", {
      get(): string {
        throw new Error("the disk\n  went away");
      },
    });
    expect(await run(["init"], io)).toBe(1);
    expect(base.stderr).toEqual(["upstairs stopped: the disk went away"]);
    expect(base.stdout).toEqual([]);
  });

  it("reports a thrown value that is not an Error", async () => {
    const base = makeIo(await repo());
    const io = Object.defineProperty({ ...base }, "cwd", {
      get(): string {
        throw "no cwd";
      },
    });
    expect(await run(["init"], io)).toBe(1);
    expect(base.stderr).toEqual(["upstairs stopped: no cwd"]);
  });

  it("runs mcp, which no longer comes later", async () => {
    const io = makeIo(await repo());
    expect(await run(["mcp", "--help"], io)).toBe(0);
    expect(io.stdout[0]).toBe("Usage: npx upstairs mcp [--root <folder>]");
    expect(io.stderr).toEqual([]);
  });
});
