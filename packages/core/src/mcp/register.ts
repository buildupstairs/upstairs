import {
  CLIENT_INFO_META_KEY,
  McpServer,
  type ServerContext,
  type StandardSchemaWithJSON,
} from "@modelcontextprotocol/server";
import { z } from "zod";
import type { ToolContext, ToolName } from "./frame.ts";
import { SERVER_INSTRUCTIONS, SERVER_TITLE, TOOL_TEXTS } from "./texts.ts";
import { TOOLS } from "./tools/index.ts";

// The ten tools on the MCP SDK. The only file of core that loads the SDK; the
// root entry of core never imports it (boundaries.test.ts).

/** The name the server gives in the MCP handshake. */
export const SERVER_NAME = "upstairs";

/**
 * The most array elements and object members one tools/call may send, all
 * levels together. The SDK refuses a larger input before any tool checks it,
 * so an oversized input costs no validation time.
 */
export const MAX_TOOL_INPUT_ELEMENTS = 200;

/**
 * What the client is told about the input: the tool's own schema. What the
 * SDK checks: nothing. The SDK would answer bad input with a protocol error;
 * the tool checks it itself and answers with `{ error: { code, message, fix } }`,
 * which the assistant can act on (as in V1).
 */
function advertised(schema: z.ZodType): StandardSchemaWithJSON {
  return {
    "~standard": {
      version: 1,
      vendor: "upstairs",
      validate: (value) => ({ value }),
      jsonSchema: schema["~standard"].jsonSchema,
    },
  };
}

const EnvelopeClient = z.object({
  [CLIENT_INFO_META_KEY]: z.object({ name: z.string() }).loose(),
});

/**
 * The client's name from the request's `_meta` envelope (protocol 2026-07-28),
 * which the SDK checked and lifted out before the tool runs; undefined for a
 * request without one, such as every request of the 2025 protocol. The name is
 * the client's to choose: `source` cleans it (decision 214).
 */
function envelopeClient(extra: ServerContext): string | undefined {
  const parsed = EnvelopeClient.safeParse(extra.mcpReq.envelope);
  return parsed.success ? parsed.data[CLIENT_INFO_META_KEY].name : undefined;
}

/**
 * The tools a cloud run's agent sees (plan P10b-1, D8): the three reads. The
 * server, not the agent, writes the run's one runs row and card, so an
 * instruction planted in the company memory can change the draft only.
 */
export const RUN_TOOLS = [
  "get_company_context",
  "get_agent_brief",
  "search_memory",
] as const satisfies readonly ToolName[];

/**
 * Registers the ten tools in TOOL_ORDER, or only those `only` names (still in
 * TOOL_ORDER), with the approved titles and descriptions, for the company of
 * `ctx`. A tool left out is not listed and cannot be called. Each result is
 * the tool's body as one JSON text; every status but `ok` is an error result.
 */
export function registerTools(
  server: McpServer,
  ctx: ToolContext,
  only?: readonly ToolName[],
): void {
  const listed = only === undefined ? TOOLS : TOOLS.filter((tool) => only.includes(tool.name));
  for (const tool of listed) {
    const { title, description } = TOOL_TEXTS[tool.name];
    server.registerTool(
      tool.name,
      {
        title,
        description,
        inputSchema: advertised(tool.input),
        // Writes stay inside Upstairs: nothing is deleted, nothing leaves it.
        annotations: tool.readOnly
          ? { readOnlyHint: true }
          : { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      },
      async (input, extra) => {
        // Each request may name its client (decision 217); the tools ask `source()` as before.
        const client = envelopeClient(extra);
        const call: ToolContext =
          client === undefined ? ctx : { ...ctx, source: () => ctx.source(client) };
        const result = await tool.call(input, call);
        return {
          content: [{ type: "text", text: JSON.stringify(result.body) }],
          isError: result.status !== "ok",
        };
      },
    );
  }
}

/**
 * The Upstairs MCP server for the company of `ctx`: the server title and
 * instructions, the input limit and the ten tools. `version` is the version
 * of the package that serves it.
 */
export function createServer(ctx: ToolContext, version: string): McpServer {
  const server = new McpServer(
    { name: SERVER_NAME, title: SERVER_TITLE, version },
    { instructions: SERVER_INSTRUCTIONS, maxToolInputElements: MAX_TOOL_INPUT_ELEMENTS },
  );
  registerTools(server, ctx);
  return server;
}
