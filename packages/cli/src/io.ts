import { fileURLToPath } from "node:url";

export type Io = {
  cwd: string;
  env: Record<string, string | undefined>;
  out: (line: string) => void;
  err: (line: string) => void;
  fetch: typeof fetch;
  now: () => Date;
  /** The running Node version, such as `24.1.0` (`process.versions.node`). */
  nodeVersion: string;
  /**
   * True when stdin is a terminal. `decide` records a founder decision only then: an assistant's
   * shell runs commands without one (the founder's option (a), 2026-12-19).
   */
  terminal: boolean;
  /** Asks the founder on the terminal and gives what he typed; empty when he typed nothing. */
  ask: (question: string) => Promise<string>;
  /** As `ask`, but `undefined` when he stops (Ctrl-C), so a command with more questions ends. */
  askOrStop: (question: string) => Promise<string | undefined>;
  /** Asks for a list, one entry per line until an empty line; `undefined` when he stops. */
  askList: (question: string) => Promise<string[] | undefined>;
  /** Waits `ms` milliseconds; tests record the wait instead. */
  sleep: (ms: number) => Promise<void>;
};

// build.mjs replaces these two names through esbuild `define`. From source
// (tests, `node src/bin.ts`) they stay undeclared, and `typeof` reads that safely.
declare const __UPSTAIRS_VERSION__: string | undefined;
declare const __UPSTAIRS_BUNDLED__: boolean | undefined;

export const VERSION: string =
  typeof __UPSTAIRS_VERSION__ === "string" ? __UPSTAIRS_VERSION__ : "0.0.0-dev";

const BUNDLED: boolean = typeof __UPSTAIRS_BUNDLED__ === "boolean" && __UPSTAIRS_BUNDLED__;

/**
 * The folder with the skills the CLI installs. In the bundle that is
 * `dist/skills` next to `dist/cli.js`; from source it is `packages/skills`.
 */
export function skillsDir(): string {
  return fileURLToPath(new URL(BUNDLED ? "./skills" : "../../skills", import.meta.url));
}
