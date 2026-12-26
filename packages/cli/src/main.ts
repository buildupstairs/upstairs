import { FolderFormatTooNew } from "@upstairs/core";
import { decide } from "./commands/decide.ts";
import { desk } from "./commands/desk.ts";
import { doctor } from "./commands/doctor.ts";
import { done } from "./commands/done.ts";
import { init } from "./commands/init.ts";
import { login } from "./commands/login.ts";
import { logout } from "./commands/logout.ts";
import { parked } from "./commands/parked.ts";
import { skills } from "./commands/skills.ts";
import { status } from "./commands/status.ts";
import { team } from "./commands/team.ts";
import { week } from "./commands/week.ts";
import { copy } from "./copy.ts";
import { UpdateRequired } from "./version.ts";
import { VERSION, type Io } from "./io.ts";

export type Command = (args: string[], io: Io) => Promise<number>;

// Only `upstairs mcp` loads the MCP SDK. Loading it at the start would add
// about 25 ms to every command, and on a Node the SDK does not run on it would
// stop every command, doctor too, which tells the founder to update Node. In
// the bundle esbuild turns the import into a lazy start of the module.
const mcp: Command = async (args, io) => (await import("./commands/mcp.ts")).mcp(args, io);

// sync loads the folder store from core's MCP module, so it starts lazily for the same reason.
// desk and parked take the folder store from @upstairs/core/store, which loads no SDK, and load
// the sync only when this device is signed in (sync/after-write.ts).
const sync: Command = async (args, io) => (await import("./commands/sync.ts")).sync(args, io);

const commands: Record<string, Command> = {
  init,
  team,
  status,
  doctor,
  sync,
  mcp,
  login,
  logout,
  desk,
  decide,
  done,
  parked,
  week,
  skills,
};

function help(io: Io): number {
  for (const line of copy.help(VERSION)) io.out(line);
  return 0;
}

async function dispatch(argv: string[], io: Io): Promise<number> {
  const [name, ...rest] = argv;
  if (name === undefined || name === "help" || name === "-h" || name === "--help") return help(io);
  if (name === "-v" || name === "--version") {
    io.out(VERSION);
    return 0;
  }
  const command = Object.hasOwn(commands, name) ? commands[name] : undefined;
  if (command === undefined) {
    io.err(name.startsWith("-") ? copy.unknownOption(name) : copy.unknownCommand(name));
    io.err(copy.usage);
    return 2;
  }
  return command(rest, io);
}

/**
 * Runs one command and returns its exit code. An unexpected exception becomes
 * one line on stderr, `upstairs stopped: <message>`, and exit code 1.
 */
export async function run(argv: string[], io: Io): Promise<number> {
  try {
    return await dispatch(argv, io);
  } catch (error) {
    if (error instanceof UpdateRequired) {
      io.err(copy.updateRequired);
      return 1;
    }
    if (error instanceof FolderFormatTooNew) {
      io.err(copy.formatTooNew);
      return 1;
    }
    const message = error instanceof Error ? error.message : String(error);
    io.err(copy.stopped(message.replace(/\s+/g, " ").trim()));
    return 1;
  }
}
