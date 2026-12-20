import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";

// The official MCP Inspector, run as a client would: one `npx` process per
// request, with `--format json` so stdout holds one JSON object. The cli and
// web Inspector suites import this file by relative path (pnpm mcp:inspect);
// pnpm test never runs it.

/** The Inspector, pinned: its flags and exit codes are read from this version. */
export const INSPECTOR = "@modelcontextprotocol/inspector@2.14.0";

/** The Inspector's exit codes the suites expect. */
export const EXIT = { ok: 0, toolError: 5 } as const;

/** The longest one Inspector run may take before it is stopped. */
const RUN_MS = 120_000;

export type Era = "legacy" | "modern";

/**
 * The server: a command the Inspector starts over stdio in `cwd` (with no
 * option after the command that the Inspector could take for its own), or a
 * Streamable HTTP endpoint.
 */
export type Target =
  | { transport: "stdio"; command: string; args: readonly string[]; cwd: string }
  | { transport: "http"; url: string };

export type InspectorRequest =
  | { method: "tools/list"; strict?: boolean }
  | { method: "tools/call"; tool: string; args: Record<string, unknown> };

export type InspectorRun = {
  /** The Inspector's arguments after `npx -y`. */
  argv: string[];
  code: number;
  stdout: string;
  stderr: string;
  /** The JSON object on stdout; undefined when stdout holds none. */
  json: Record<string, unknown> | undefined;
};

const JsonObject = z.record(z.string(), z.unknown());

/** The Inspector's arguments for one request; the target comes last. */
export function inspectorArgs(target: Target, era: Era, request: InspectorRequest): string[] {
  const args = [INSPECTOR, "--cli", "--format", "json", "--protocol-era", era];
  args.push("--method", request.method);
  if (request.method === "tools/list" && request.strict === true) args.push("--strict");
  if (request.method === "tools/call") {
    args.push("--tool-name", request.tool, "--tool-args-json", JSON.stringify(request.args));
  }
  if (target.transport === "stdio") {
    // The Inspector hands a stdio server the SDK's default environment, HOME included. A
    // server that is `upstairs mcp` would then find the machine's credentials and sync the test
    // fixture into a real company. An empty config folder and a dead address keep it signed
    // out wherever this runs (`-e KEY=VALUE`, Inspector 2.14.0's --help).
    const config = join(tmpdir(), `upstairs-inspect-config-${randomUUID()}`);
    args.push("-e", `XDG_CONFIG_HOME=${config}`, "-e", "UPSTAIRS_URL=http://localhost:9");
    args.push("--cwd", target.cwd, target.command, ...target.args);
  } else {
    // The Inspector guesses the transport only from a path that ends in /mcp.
    args.push("--transport", "http", target.url);
  }
  return args;
}

function parseJson(text: string): Record<string, unknown> | undefined {
  try {
    const parsed = JsonObject.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/** Runs `npx -y <args>` and resolves with its exit code and output; a run that hangs is stopped. */
function npx(args: readonly string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((done, fail) => {
    const child = spawn("npx", ["-y", ...args], { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    const timer = setTimeout(() => child.kill("SIGKILL"), RUN_MS);
    child.on("error", (error) => {
      clearTimeout(timer);
      fail(error);
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (code === null) {
        fail(new Error(`npx ${args.join(" ")} stopped by ${signal ?? "a signal"}:\n${stderr}`));
        return;
      }
      done({ code, stdout, stderr });
    });
  });
}

/** One request through the Inspector to `target` in protocol era `era`. */
export async function inspect(
  target: Target,
  era: Era,
  request: InspectorRequest,
): Promise<InspectorRun> {
  const argv = inspectorArgs(target, era, request);
  const { code, stdout, stderr } = await npx(argv);
  return { argv, code, stdout, stderr, json: parseJson(stdout.trim()) };
}

/** The Inspector's version (`--cli --version`). The first run also fills the npx cache. */
export async function inspectorVersion(): Promise<string> {
  const { code, stdout, stderr } = await npx([INSPECTOR, "--cli", "--version"]);
  if (code !== 0) throw new Error(`${INSPECTOR} --cli --version exited ${code}:\n${stderr}`);
  return stdout.trim();
}

/** A run for an assertion message: the command, the exit code and both outputs. */
export function shown(run: InspectorRun): string {
  return [
    `npx -y ${run.argv.join(" ")}`,
    `exit ${run.code}`,
    `stdout: ${run.stdout.trim()}`,
    `stderr: ${run.stderr.trim()}`,
  ].join("\n");
}

const ListEnvelope = z.object({
  result: z.object({
    tools: z.array(
      z.looseObject({
        name: z.string(),
        title: z.string().optional(),
        description: z.string().optional(),
      }),
    ),
  }),
});

export type ListedTool = z.infer<typeof ListEnvelope>["result"]["tools"][number];

/** The tools of a tools/list run. */
export function listedTools(run: InspectorRun): ListedTool[] {
  return ListEnvelope.parse(run.json).result.tools;
}

const CallEnvelope = z.object({
  result: z.looseObject({
    content: z.tuple([z.object({ type: z.literal("text"), text: z.string() })]),
    isError: z.boolean().optional(),
  }),
});

/** The body of a tools/call run: the JSON object in the result's one text block. */
export function toolBody(run: InspectorRun): Record<string, unknown> {
  const { text } = CallEnvelope.parse(run.json).result.content[0];
  return JsonObject.parse(JSON.parse(text));
}

/** The error of a refused call, as every tool gives it. */
export const ErrorBody = z.object({
  error: z.object({ code: z.string(), message: z.string(), fix: z.string() }),
});
