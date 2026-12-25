import { Console } from "node:console";
import { appendFileSync } from "node:fs";
import { stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { JSONRPCMessage, McpServer } from "@modelcontextprotocol/server";
import { serveStdio, StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { z } from "zod";
import { FOLDER, localDate, localWeekStart, syncToolOf, type SyncTool } from "@upstairs/core";
import { createServer, FolderStore, lineText, type ToolContext } from "@upstairs/core/mcp";
import { stateBrief } from "@upstairs/templates/brief-state";
import { copy } from "../copy.ts";
import { VERSION, type Io } from "../io.ts";
import { findRoot } from "../root.ts";
import { SYNC_LOCK_WAIT_MS } from "../sync/engine.ts";
import { startMcpSync, syncingStore, type McpSync } from "../sync/mcp-sync.ts";
import { oneLine } from "../text.ts";
import { printable } from "../zip.ts";

/** The source of a write when the client names itself in no handshake, or with nothing left after cleaning. */
export const LOCAL_SOURCE: string = copy.mcp.localSource;

/** The most characters of the client's name a source keeps. */
const CLIENT_NAME_MAX = 120;

/**
 * The client's name from the MCP handshake as the source of what the tools
 * write. The name is the client's to choose, so it goes through `lineText`
 * (one line, no control characters) and keeps at most CLIENT_NAME_MAX
 * characters; a missing or empty name gives LOCAL_SOURCE.
 */
function clientSource(name: string | undefined): string {
  const clean = Array.from(lineText(name ?? ""))
    .slice(0, CLIENT_NAME_MAX)
    .join("")
    .trimEnd();
  return clean === "" ? LOCAL_SOURCE : clean;
}

/**
 * The tool context for the folder at `root`: the company comes from the
 * folder the server serves, never from tool input. `today` and `thisWeek`
 * follow `io.now()` in the founder's local time at each call, and `source`
 * takes the name of the request's envelope when the client sent one, else asks
 * `clientName` at each call, since an older client names itself only in the
 * handshake.
 *
 * With `sync` (this device is signed in, call 358), every write that lands
 * tells the sync, which runs within 5 seconds, and a write waits for the
 * lock longer than a sync's request can take, so it never answers `busy`
 * over a sync. A read tool syncs first, for at most READ_WAIT_MS (`McpSync.fresh`);
 * without `sync` the store is the folder's alone and nothing
 * reaches the network.
 *
 * When `UPSTAIRS_MCP_TRACE` names a file (relative to `io.cwd`), it gets one
 * JSON line `{ at, event: "start" }` now and one line `{ at, tool, status, ms }`
 * per tool call, never with content. The start line throws when the file
 * cannot be written, so a test that asked for a trace sees the server stop.
 */
export function mcpContext(
  root: string,
  io: Io,
  clientName: () => string | undefined,
  sync?: McpSync,
): ToolContext {
  // A sync holds the folder's lock while its request runs, so with sync on a write outwaits it.
  const folder =
    sync === undefined
      ? new FolderStore(root)
      : new FolderStore(root, { lockWaitMs: SYNC_LOCK_WAIT_MS });
  const ctx: ToolContext = {
    store: sync === undefined ? folder : syncingStore(folder, sync),
    // A read tool answers from the Desk's state of now, or says how old its state is.
    ...(sync === undefined ? {} : { refresh: () => sync.fresh() }),
    today: () => localDate(io.now()),
    thisWeek: () => localWeekStart(io.now()),
    // A client on the 2026-07-28 protocol names itself in each request's envelope, which
    // registerTools passes in; an older one only in the handshake (decision 217).
    source: (client) => clientSource(client ?? clientName()),
    // rc Task 11 (decision 743 item 6): get_agent_brief adds the brief's sections, built from
    // the folder by the cloud run's builder, so the founder's own tool reads the same sections.
    brief: async (input) => stateBrief(input),
  };
  const file = io.env.UPSTAIRS_MCP_TRACE;
  if (file === undefined || file === "") return ctx;
  const path = resolve(io.cwd, file);
  const append = (entry: Record<string, unknown>): void => {
    appendFileSync(path, `${JSON.stringify(entry)}\n`, "utf8");
  };
  append({ at: io.now().toISOString(), event: "start" });
  ctx.onCall = ({ tool, status, ms }) => append({ at: io.now().toISOString(), tool, status, ms });
  return ctx;
}

/**
 * The longest time the server waits, once stdin has closed, for the tool
 * calls it still runs. A write call can wait for the write lock twice, 2 s
 * each: once for the weekly review card and once for its own change. A
 * second more is for the work itself.
 */
export const FINISH_CALLS_MS = 5_000;

type RequestId = string | number;

/** The id of a tools/call request, else undefined. */
function toolCallId(message: JSONRPCMessage): RequestId | undefined {
  return "method" in message && message.method === "tools/call" && "id" in message
    ? message.id
    : undefined;
}

/** The id a response answers, else undefined. */
function answeredId(message: JSONRPCMessage): RequestId | undefined {
  return !("method" in message) && "id" in message ? message.id : undefined;
}

const clientInfo = z.object({ name: z.string() });
const namedParams = z.union([
  z.object({ clientInfo }).transform((p) => p.clientInfo.name),
  z
    .object({ _meta: z.object({ "io.modelcontextprotocol/clientInfo": clientInfo }) })
    .transform((p) => p._meta["io.modelcontextprotocol/clientInfo"].name),
]);

/**
 * The AI tool a message's client is, from the handshake or the request's envelope; undefined
 * when the message names no client. Only the fixed list's word is kept, for the sync.
 */
function toolOfMessage(message: JSONRPCMessage): SyncTool | undefined {
  const read = namedParams.safeParse("params" in message ? message.params : undefined);
  return read.success ? syncToolOf(read.data) : undefined;
}

/**
 * The SDK's stdio transport, with a promise that settles once it has closed.
 * It keeps the ids of the tool calls it received and has not answered yet.
 * When stdin closes, the SDK would close the connection at once and drop
 * those calls, maybe in the middle of a write that holds the lock, so the
 * transport first waits until they are answered, for at most `finishMs`.
 * It also keeps which AI tool the client is (`tool`).
 */
class ClosingTransport extends StdioServerTransport {
  readonly closed: Promise<void>;
  tool: SyncTool | undefined;
  readonly #finishMs: number;
  readonly #pending = new Set<RequestId>();
  #settle: () => void = () => undefined;
  #idle: () => void = () => undefined;
  #closing: Promise<void> | undefined;

  constructor(finishMs: number) {
    super();
    this.#finishMs = finishMs;
    this.closed = new Promise((settle) => {
      this.#settle = settle;
    });
  }

  // serveStdio sets onmessage before it starts the transport.
  override async start(): Promise<void> {
    const deliver = this.onmessage;
    this.onmessage = (message) => {
      const id = toolCallId(message);
      if (id !== undefined) this.#pending.add(id);
      this.tool = toolOfMessage(message) ?? this.tool;
      deliver?.(message);
    };
    await super.start();
  }

  override send(message: JSONRPCMessage): Promise<void> {
    // The write starts here, before close() can go on.
    const sent = super.send(message);
    const id = answeredId(message);
    if (id !== undefined && this.#pending.delete(id) && this.#pending.size === 0) this.#idle();
    return sent;
  }

  // The transport closes itself when stdin ends or stdout breaks, and serveStdio
  // closes it when the connection ends: each way goes through close(), which
  // can come more than once.
  override close(): Promise<void> {
    this.#closing ??= this.#finish();
    return this.#closing;
  }

  async #finish(): Promise<void> {
    await this.#answered();
    await super.close();
    this.#settle();
  }

  /** Resolves once no tool call waits for its answer, or after finishMs. */
  #answered(): Promise<void> {
    if (this.#pending.size === 0) return Promise.resolve();
    return new Promise((done) => {
      const timer = setTimeout(done, this.#finishMs);
      this.#idle = () => {
        clearTimeout(timer);
        done();
      };
    });
  }
}

/**
 * Serves `root` on stdin and stdout until the transport closes. serveStdio
 * calls the factory once per connection, and once more for a probe it may
 * throw away; every server shares one context, and `source` reads the name
 * from the newest server, the one that serves the connection. When this
 * device is signed in, it syncs at its start and after writes (call 358),
 * and sends a pending sync before it returns.
 *
 * While it serves, everything the process prints through `console` goes to
 * stderr: stdout carries only the protocol, and a bundled library prints
 * debug lines with console.log when the environment asks for them (yaml with
 * LOG_TOKENS or LOG_STREAM), an environment the client passes on.
 */
async function serve(root: string, io: Io): Promise<number> {
  let newest: McpServer | undefined;
  const transport = new ClosingTransport(FINISH_CALLS_MS);
  const sync = await startMcpSync(root, io, { tool: () => transport.tool });
  const ctx = mcpContext(root, io, () => newest?.server.getClientVersion()?.name, sync);
  const previous = globalThis.console;
  globalThis.console = new Console({ stdout: process.stderr, stderr: process.stderr });
  try {
    serveStdio(
      () => {
        newest = createServer(ctx, VERSION);
        return newest;
      },
      { transport, onerror: (error) => io.err(copy.mcp.error(oneLine(error.message))) },
    );
    await transport.closed;
    // A write's sync still pending goes now, before the process ends.
    await sync?.flush();
  } finally {
    globalThis.console = previous;
  }
  return 0;
}

function usage(io: Io, line: string): number {
  io.err(line);
  io.err(copy.mcp.usage);
  return 2;
}

type Parsed = { help: true } | { help: false; root: string | undefined };

/** Reads `--root <folder>` and `--help`, in order. A usage error prints its lines and gives 2. */
function parseArgs(args: string[], io: Io): Parsed | number {
  let root: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    if (arg === "-h" || arg === "--help") return { help: true };
    if (arg === "--root") {
      const value = args[i + 1];
      if (value === undefined || value === "" || value.startsWith("-")) {
        return usage(io, copy.mcp.needsRoot);
      }
      root = value;
      i += 1;
      continue;
    }
    const shown = printable(arg);
    return usage(
      io,
      arg.startsWith("-") ? copy.unknownOption(shown) : copy.unexpectedArgument("mcp", shown),
    );
  }
  return { help: false, root };
}

async function isFolder(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/**
 * `upstairs mcp [--root <folder>]`: serves the project's `upstairs/` folder
 * to an AI tool over MCP on stdin and stdout, and gives 0 once stdin closes
 * and the tool calls still running have their answers. The project is the
 * resolved `--root`, else the project root above `io.cwd`, else `io.cwd`
 * itself; a folder without a company is served too, and its tools answer
 * that it is not set up. When it has no `upstairs/`, a line on stderr names
 * the folder. While it serves, stdout carries only the protocol: every other
 * line goes to stderr.
 */
export async function mcp(args: string[], io: Io): Promise<number> {
  const parsed = parseArgs(args, io);
  if (typeof parsed === "number") return parsed;
  if (parsed.help) {
    for (const line of copy.mcp.help) io.out(line);
    return 0;
  }
  let root: string;
  if (parsed.root === undefined) {
    root = (await findRoot(io.cwd)) ?? resolve(io.cwd);
  } else {
    root = resolve(io.cwd, parsed.root);
    if (!(await isFolder(root))) {
      io.err(copy.mcp.noFolder(printable(root)));
      return 1;
    }
  }
  // The tools would tell the founder to set the project up, which is wrong
  // when only the folder is: the log names the folder.
  if (!(await isFolder(join(root, FOLDER)))) io.err(copy.mcp.noCompanyFolder(printable(root)));
  return serve(root, io);
}
