import { setTimeout as wait } from "node:timers/promises";
import { run } from "./main.ts";
import type { Io } from "./io.ts";
import { exitCode, lineWriter } from "./output.ts";

const stdout = lineWriter(process.stdout);
const stderr = lineWriter(process.stderr);

const io: Io = {
  cwd: process.cwd(),
  env: process.env,
  out: stdout.write,
  err: stderr.write,
  fetch: globalThis.fetch,
  now: () => new Date(),
  nodeVersion: process.versions.node,
  terminal: process.stdin.isTTY === true,
  sleep: async (ms) => {
    await wait(ms);
  },
};

const code = await run(process.argv.slice(2), io);
await Promise.all([stdout.flush(), stderr.flush()]);
process.exit(exitCode(code, [stdout, stderr]));
