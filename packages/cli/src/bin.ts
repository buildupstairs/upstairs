import { setTimeout as wait } from "node:timers/promises";
import { askListOn, askOn, askOrStopOn, noneLeft } from "./ask.ts";
import { run } from "./main.ts";
import type { Io } from "./io.ts";
import { exitCode, lineWriter } from "./output.ts";

const stdout = lineWriter(process.stdout);
const stderr = lineWriter(process.stderr);

/** An ask on the terminal: what the question is about must be on the screen before it. */
const onScreen =
  <T>(ask: (question: string) => Promise<T>) =>
  async (question: string): Promise<T> => {
    await Promise.all([stdout.flush(), stderr.flush()]);
    return ask(question);
  };

/** What a paste at one question leaves for the list after it. */
const left = noneLeft();

const io: Io = {
  cwd: process.cwd(),
  env: process.env,
  out: stdout.write,
  err: stderr.write,
  fetch: globalThis.fetch,
  now: () => new Date(),
  nodeVersion: process.versions.node,
  terminal: process.stdin.isTTY === true,
  ask: onScreen(askOn(process.stdin, process.stdout)),
  askOrStop: onScreen(askOrStopOn(process.stdin, process.stdout, left)),
  askList: onScreen(askListOn(process.stdin, process.stdout, left)),
  sleep: async (ms) => {
    await wait(ms);
  },
};

const code = await run(process.argv.slice(2), io);
await Promise.all([stdout.flush(), stderr.flush()]);
process.exit(exitCode(code, [stdout, stderr]));
