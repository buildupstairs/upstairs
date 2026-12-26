import { lstat, mkdir, mkdtemp, readdir, readFile, readlink, realpath, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { saveCredential } from "../src/credentials.ts";
import type { Io } from "../src/io.ts";

export type TestIo = Io & {
  stdout: string[];
  stderr: string[];
  slept: number[];
  /** The questions the command asked. */
  asked: string[];
};

export type MakeIoOptions = {
  env?: Record<string, string | undefined>;
  fetch?: typeof fetch;
  now?: () => Date;
  nodeVersion?: string;
  /** stdin is a terminal; the default, as a founder runs a command. */
  terminal?: boolean;
  /** What the founder types at a question; "y" by default. */
  answer?: string | (() => Promise<string>);
  /**
   * What the founder does at the questions of a command he can stop, in order: a line, the lines
   * of a list, or `undefined` for Ctrl-C. A question past the last one fails the test.
   */
  typed?: (string | string[] | undefined)[];
  /** Runs before each of those answers, with the number of the question from 0. */
  beforeTyped?: (at: number) => Promise<void>;
};

const noFetch: typeof fetch = () => {
  throw new Error("This test does not expect a network call.");
};

/**
 * The environment of a test's io: a config folder of its own that holds nothing, so no test
 * reads the credentials file of the machine it runs on (a signed-in founder's Mac included).
 * A test that names its own XDG_CONFIG_HOME or HOME keeps it.
 */
function isolated(env: MakeIoOptions["env"]): Record<string, string | undefined> {
  if (env?.XDG_CONFIG_HOME !== undefined || env?.HOME !== undefined) return env;
  return { XDG_CONFIG_HOME: join(tmpdir(), `upstairs-cli-config-${randomUUID()}`), ...env };
}

export function makeIo(cwd: string, opts: MakeIoOptions = {}): TestIo {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const slept: number[] = [];
  const asked: string[] = [];
  const { answer = "y" } = opts;
  const typed = [...(opts.typed ?? [])];
  let at = 0;
  const next = async (question: string): Promise<string | string[] | undefined> => {
    asked.push(question);
    if (typed.length === 0) throw new Error(`This test does not expect the question: ${question}`);
    await opts.beforeTyped?.(at++);
    return typed.shift();
  };
  return {
    cwd,
    env: isolated(opts.env),
    out: (line) => stdout.push(line),
    err: (line) => stderr.push(line),
    fetch: opts.fetch ?? noFetch,
    now: opts.now ?? (() => new Date("2026-11-09T09:00:00Z")),
    nodeVersion: opts.nodeVersion ?? "24.0.0",
    terminal: opts.terminal ?? true,
    ask: async (question) => {
      asked.push(question);
      return typeof answer === "string" ? answer : answer();
    },
    askOrStop: async (question) => {
      const line = await next(question);
      if (Array.isArray(line)) throw new Error(`"${question}" takes one line`);
      return line;
    },
    askList: async (question) => {
      const lines = await next(question);
      if (typeof lines === "string") throw new Error(`"${question}" takes a list`);
      return lines;
    },
    // A wait is recorded, never waited, so a test of a retry stays fast.
    sleep: async (ms) => {
      slept.push(ms);
    },
    stdout,
    stderr,
    slept,
    asked,
  };
}

/** A fresh folder with an empty `.git/`. The caller removes it in `afterEach`. */
export async function tempRepo(): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "upstairs-cli-")));
  await mkdir(join(dir, ".git"));
  return dir;
}

/** A fresh folder with neither `upstairs/` nor `.git`. The caller removes it in `afterEach`. */
export async function tempDir(): Promise<string> {
  return realpath(await mkdtemp(join(tmpdir(), "upstairs-cli-")));
}

/**
 * Every entry under `root` by its `/`-separated relative path: a file maps to
 * its content, a folder (key ends in `/`) to `""`, a symlink to `-> <target>`.
 * The top-level `.git` is left out. Symlinks are not followed.
 */
export async function snapshotTree(root: string, rel = ""): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const name of (await readdir(join(root, rel))).sort()) {
    if (rel === "" && name === ".git") continue;
    const path = rel === "" ? name : `${rel}/${name}`;
    const info = await lstat(join(root, path));
    if (info.isSymbolicLink()) {
      out[path] = `-> ${await readlink(join(root, path))}`;
    } else if (info.isDirectory()) {
      out[`${path}/`] = "";
      Object.assign(out, await snapshotTree(root, path));
    } else {
      out[path] = await readFile(join(root, path), "utf8");
    }
  }
  return out;
}

/**
 * Makes this process look like a signed-in founder's machine until `restore()`: HOME and
 * XDG_CONFIG_HOME name a temp folder whose credentials file holds a fake token for the live
 * server and one for a dead local address (UPSTAIRS_URL points there, so a test that leaks into
 * it fails loudly and sends nothing anywhere). The token opens nothing. A guard test uses it to
 * prove that no test reads the machine's credentials.
 */
export async function signedInMachine(): Promise<{ home: string; restore: () => Promise<void> }> {
  const home = await realpath(await mkdtemp(join(tmpdir(), "upstairs-cli-home-")));
  const config = join(home, ".config");
  for (const origin of ["https://buildupstairs.com", "http://localhost:9"]) {
    await saveCredential({ XDG_CONFIG_HOME: config }, origin, {
      token: "guard-test-fake-token".padEnd(43, "x"),
      companyId: "ad516070-8e92-43a4-aebf-3a4b5c6d7e8f",
      companyName: "Founder Co",
      label: "founder laptop",
      createdAt: "2026-11-22T09:00:00.000Z",
    });
  }
  const names = ["HOME", "XDG_CONFIG_HOME", "UPSTAIRS_URL"] as const;
  const saved = names.map((name) => [name, process.env[name]] as const);
  process.env.HOME = home;
  process.env.XDG_CONFIG_HOME = config;
  process.env.UPSTAIRS_URL = "http://localhost:9";
  return {
    home,
    restore: async () => {
      for (const [name, value] of saved) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
      await rm(home, { recursive: true, force: true });
    },
  };
}

/**
 * Keeps the CLI processes this file spawns signed out: process.env, which a child inherits,
 * names an empty config folder and a dead server address until `restore()`. For a file whose
 * children run the built bundle with no env of their own.
 */
export function signedOutProcess(): () => void {
  const names = ["XDG_CONFIG_HOME", "UPSTAIRS_URL"] as const;
  const saved = names.map((name) => [name, process.env[name]] as const);
  process.env.XDG_CONFIG_HOME = join(tmpdir(), `upstairs-cli-config-${randomUUID()}`);
  process.env.UPSTAIRS_URL = "http://localhost:9";
  return () => {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  };
}
