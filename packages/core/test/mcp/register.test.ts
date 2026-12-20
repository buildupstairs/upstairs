import { createMcpHandler, McpServer, type McpHttpHandler } from "@modelcontextprotocol/server";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  createServer,
  MAX_TOOL_INPUT_ELEMENTS,
  MemoryStore,
  registerTools,
  RUN_TOOLS,
  SERVER_NAME,
  TOOLS,
  type ToolContext,
  type ToolName,
} from "../../src/mcp/index.ts";
import { SERVER_INSTRUCTIONS, SERVER_TITLE, TOOL_ORDER, TOOL_TEXTS } from "../../src/mcp/texts.ts";
import { lumenState, testContext } from "./helpers.ts";
import { TOOL_CASES } from "./tool-cases.ts";

// The ten tools on the MCP SDK, over JSON-RPC in process: the SDK's HTTP
// handler serves the server that createServer builds, as an endpoint would.

const VERSION = "0.0.0-test";

// Copied on purpose (spec 6.6 and 12): a change to the names shows in two places.
const NAMES = [
  "get_company_context",
  "search_memory",
  "get_agent_brief",
  "get_card",
  "check_plan",
  "park_idea",
  "capture",
  "send_upstairs",
  "report_result",
  "log_run",
];
const READS = ["get_company_context", "search_memory", "get_agent_brief", "get_card", "check_plan"];

const handlers: McpHttpHandler[] = [];

afterEach(async () => {
  await Promise.all(handlers.splice(0).map((handler) => handler.close()));
});

/** A fresh Lumen in memory, on Wednesday 2026-11-11. */
function lumen(): ToolContext {
  return testContext(new MemoryStore(lumenState()));
}

/** The SDK's HTTP handler over the server createServer builds for `ctx`. */
function serve(ctx: ToolContext): McpHttpHandler {
  const handler = createMcpHandler(() => createServer(ctx, VERSION));
  handlers.push(handler);
  return handler;
}

const RpcResult = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.literal(1),
  result: z.record(z.string(), z.unknown()),
});

/** One JSON-RPC request; the answer is plain JSON or one server-sent event. */
async function rpc(
  handler: McpHttpHandler,
  method: string,
  params: Record<string, unknown> = {},
  headers: Record<string, string> = {},
): Promise<Record<string, unknown>> {
  const response = await handler.fetch(
    new Request("http://localhost/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...headers,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
  );
  const body = await response.text();
  expect(response.status, body).toBe(200);
  const json = body.trimStart().startsWith("{")
    ? body
    : (body
        .split(/\r?\n/)
        .find((line) => line.startsWith("data:"))
        ?.slice(5) ?? "");
  return RpcResult.parse(JSON.parse(json)).result;
}

const ListedTool = z.object({
  name: z.string(),
  title: z.string(),
  description: z.string(),
  inputSchema: z
    .object({
      type: z.literal("object"),
      properties: z.record(z.string(), z.unknown()).optional(),
      required: z.array(z.string()).optional(),
    })
    .loose(),
  annotations: z.record(z.string(), z.unknown()).optional(),
});
type ListedTool = z.infer<typeof ListedTool>;

async function listTools(handler: McpHttpHandler): Promise<ListedTool[]> {
  const result = await rpc(handler, "tools/list");
  return z.array(ListedTool).parse(result.tools);
}

const CallResult = z.object({
  content: z.tuple([z.object({ type: z.literal("text"), text: z.string() })]),
  isError: z.boolean(),
});

/** A tools/call: whether the result is an error, and its one text. */
async function call(
  handler: McpHttpHandler,
  name: string,
  args: unknown,
): Promise<{ isError: boolean; text: string }> {
  const result = CallResult.parse(await rpc(handler, "tools/call", { name, arguments: args }));
  return { isError: result.isError, text: result.content[0].text };
}

const Body = z.record(z.string(), z.unknown());
const ErrorBody = z.object({
  error: z.object({ code: z.string(), message: z.string().min(1), fix: z.string().min(1) }),
});

/** The fields of a tool's zod object schema, and the ones a call must send. */
function fields(schema: z.ZodType): { keys: string[]; required: string[] } {
  if (!(schema instanceof z.ZodObject)) throw new Error("a tool input is not a zod object");
  const entries = Object.entries(schema.shape as Record<string, z.ZodType>);
  return {
    keys: entries.map(([key]) => key),
    required: entries.filter(([, field]) => !field.safeParse(undefined).success).map(([k]) => k),
  };
}

/**
 * `input` with unknown keys added until it has `total` members. The tool's
 * schema drops unknown keys, so every field still passes its own check.
 */
function padded(input: Record<string, unknown>, total: number): Record<string, unknown> {
  const out: Record<string, unknown> = { ...input };
  for (let i = 0; Object.keys(out).length < total; i += 1) out[`pad_${i}`] = 0;
  return out;
}

function caseOf(tool: string) {
  const found = TOOL_CASES.find((c) => c.tool === tool);
  if (!found) throw new Error(`no case for ${tool}`);
  return found;
}

describe("createServer", () => {
  it("introduces itself as upstairs with the server instructions", async () => {
    const result = await rpc(serve(lumen()), "initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test-client", version: "0" },
    });
    expect(SERVER_NAME).toBe("upstairs");
    expect(result.serverInfo).toEqual({ name: "upstairs", title: SERVER_TITLE, version: VERSION });
    expect(result.instructions).toBe(SERVER_INSTRUCTIONS);
  });

  it("lists the ten tools in order with their approved titles and descriptions", async () => {
    const tools = await listTools(serve(lumen()));
    expect(TOOL_ORDER).toEqual(NAMES);
    expect(TOOLS.map((tool) => tool.name)).toEqual(NAMES);
    expect(tools.map((tool) => tool.name)).toEqual(NAMES);
    for (const tool of tools) {
      const texts = TOOL_TEXTS[tool.name as keyof typeof TOOL_TEXTS];
      expect({ title: tool.title, description: tool.description }, tool.name).toEqual(texts);
    }
  });

  it("marks the five reads read-only and the writes neither destructive nor open-world", async () => {
    const tools = await listTools(serve(lumen()));
    for (const tool of tools) {
      expect(tool.annotations, tool.name).toEqual(
        READS.includes(tool.name)
          ? { readOnlyHint: true }
          : { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      );
    }
    expect(TOOLS.filter((tool) => tool.readOnly).map((tool) => tool.name)).toEqual(READS);
  });

  it("advertises each tool's input schema from its zod schema", async () => {
    const tools = await listTools(serve(lumen()));
    for (const tool of TOOLS) {
      const listed = tools.find((t) => t.name === tool.name);
      const { keys, required } = fields(tool.input);
      expect(Object.keys(listed?.inputSchema.properties ?? {}), tool.name).toEqual(keys);
      expect([...(listed?.inputSchema.required ?? [])].sort(), tool.name).toEqual(required.sort());
      // Ajv reads URIs only through these keys (global constraints, the pin of the SDK).
      expect(JSON.stringify(listed?.inputSchema), tool.name).not.toMatch(/"\$(ref|id)"/);
    }
    // The comparison above holds fields: capture advertises all six, three of them required.
    const capture = tools.find((t) => t.name === "capture");
    expect(Object.keys(capture?.inputSchema.properties ?? {})).toEqual([
      "kind",
      "text",
      "origin",
      "source",
      "quote",
      "topic",
    ]);
    expect(capture?.inputSchema.required).toEqual(["kind", "text", "origin"]);
  });

  it.each(TOOL_CASES)("$tool answers its valid input with a message and its keys", async (c) => {
    const { isError, text } = await call(serve(lumen()), c.tool, c.valid);
    expect(isError, text).toBe(false);
    const body = Body.parse(JSON.parse(text));
    expect(typeof body.message, text).toBe("string");
    expect(Object.keys(body)).toEqual(expect.arrayContaining(["message", ...c.keys]));
  });

  it.each(TOOL_CASES.filter((c) => c.invalid !== undefined))(
    "$tool refuses its invalid input as an error with code, message and fix",
    async (c) => {
      const { isError, text } = await call(serve(lumen()), c.tool, c.invalid);
      expect(isError, text).toBe(true);
      expect(ErrorBody.parse(JSON.parse(text)).error.code).toBe("invalid_input");
    },
  );

  it("answers a refusal other than invalid input as an error too", async () => {
    const { isError, text } = await call(serve(lumen()), "get_card", { card: "G99" });
    expect(isError, text).toBe(true);
    expect(ErrorBody.parse(JSON.parse(text)).error.code).toBe("not_found");
  });

  it("refuses an options array of 10,000 items within one second", async () => {
    const ctx = lumen();
    const handler = serve(ctx);
    const desk = (await ctx.store.load()).state.desk;
    const options = Array.from({ length: 10_000 }, (_, i) => ({
      label: `Option ${i}`,
      effect: "The founder gets this option.",
    }));
    const started = performance.now();
    const { isError } = await call(handler, "send_upstairs", {
      ...caseOf("send_upstairs").valid,
      kind: "decision",
      options,
    });
    expect(performance.now() - started).toBeLessThan(1000);
    expect(isError).toBe(true);
    expect((await ctx.store.load()).state.desk).toEqual(desk);
  });

  it("refuses more than MAX_TOOL_INPUT_ELEMENTS elements even when every field passes", async () => {
    expect(MAX_TOOL_INPUT_ELEMENTS).toBe(200);
    const valid = caseOf("capture").valid;
    // Only plain values, so the input's elements are its keys.
    expect(Object.values(valid).every((v) => v === null || typeof v !== "object")).toBe(true);

    const atLimit = await call(serve(lumen()), "capture", padded(valid, MAX_TOOL_INPUT_ELEMENTS));
    expect(atLimit.isError, atLimit.text).toBe(false);
    expect(Body.parse(JSON.parse(atLimit.text)).saved).toBe("D3");

    const ctx = lumen();
    const decisions = (await ctx.store.load()).state.decisions;
    const over = await call(serve(ctx), "capture", padded(valid, MAX_TOOL_INPUT_ELEMENTS + 1));
    expect(over.isError, over.text).toBe(true);
    expect(over.text).toContain(`maximum of ${MAX_TOOL_INPUT_ELEMENTS} elements`);
    expect((await ctx.store.load()).state.decisions).toEqual(decisions);
  });
});

describe("registerTools with a list of tools", () => {
  /** The SDK's HTTP handler over a server with only `only`'s tools registered. */
  function serveOnly(ctx: ToolContext, only: readonly ToolName[]): McpHttpHandler {
    const handler = createMcpHandler(() => {
      const server = new McpServer({ name: SERVER_NAME, version: VERSION });
      registerTools(server, ctx, only);
      return server;
    });
    handlers.push(handler);
    return handler;
  }

  it("RUN_TOOLS names the three reads of a cloud run (D8)", () => {
    expect([...RUN_TOOLS]).toEqual(["get_company_context", "get_agent_brief", "search_memory"]);
    for (const name of RUN_TOOLS) expect(READS, name).toContain(name);
  });

  it("lists exactly RUN_TOOLS, in the server's order, with their approved texts", async () => {
    const tools = await listTools(serveOnly(lumen(), RUN_TOOLS));
    expect(tools.map((tool) => tool.name)).toEqual(
      TOOL_ORDER.filter((name) => (RUN_TOOLS as readonly string[]).includes(name)),
    );
    expect(tools).toHaveLength(3);
    for (const tool of tools) {
      const texts = TOOL_TEXTS[tool.name as keyof typeof TOOL_TEXTS];
      expect({ title: tool.title, description: tool.description }, tool.name).toEqual(texts);
      expect(tool.annotations, tool.name).toEqual({ readOnlyHint: true });
    }
  });

  it("runs a listed tool and knows no other", async () => {
    const handler = serveOnly(lumen(), RUN_TOOLS);
    const context = await call(handler, "get_company_context", {});
    expect(context.isError, context.text).toBe(false);

    const response = await handler.fetch(
      new Request("http://localhost/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "capture", arguments: caseOf("capture").valid },
        }),
      }),
    );
    const body = await response.text();
    expect(body).not.toContain('"saved"');
    expect(body).toMatch(/capture/);
    expect(body).toMatch(/not found|unknown/i);
  });

  it("with every name registers all ten (createServer, without a list, is tested above)", async () => {
    const tools = await listTools(serveOnly(lumen(), TOOL_ORDER));
    expect(tools.map((tool) => tool.name)).toEqual(NAMES);
  });
});

describe("the client's name", () => {
  // What a client on the 2026-07-28 protocol sends in every request instead of
  // a handshake (decision 217): the revision, its capabilities and its name.
  const envelope = (name: unknown) => ({
    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
    "io.modelcontextprotocol/clientCapabilities": {},
    "io.modelcontextprotocol/clientInfo": { name, version: "1.0.0" },
  });

  /** Lumen, with `source` recording the client name each call passes. */
  function recording(): { ctx: ToolContext; names: (string | undefined)[] } {
    const names: (string | undefined)[] = [];
    const ctx = testContext(new MemoryStore(lumenState()), {
      source: (client) => {
        names.push(client);
        return client ?? "fallback";
      },
    });
    return { ctx, names };
  }

  async function sourceOfCapture(ctx: ToolContext, meta?: Record<string, unknown>) {
    const result = CallResult.parse(
      await rpc(
        serve(ctx),
        "tools/call",
        {
          name: "capture",
          arguments: caseOf("capture").valid,
          ...(meta === undefined ? {} : { _meta: meta }),
        },
        meta === undefined
          ? {}
          : {
              "mcp-protocol-version": "2026-07-28",
              "mcp-method": "tools/call",
              "mcp-name": "capture",
            },
      ),
    );
    expect(result.isError, result.content[0].text).toBe(false);
    const decisions = (await ctx.store.load()).state.decisions ?? [];
    return decisions.find((d) => d.id === "D3")?.source;
  }

  it("gives source the name from the envelope of a 2026-07-28 request", async () => {
    const { ctx, names } = recording();
    expect(await sourceOfCapture(ctx, envelope("claude-envelope"))).toContain("claude-envelope");
    expect(names).toContain("claude-envelope");
    expect(names.every((name) => name === "claude-envelope")).toBe(true);
  });

  it("gives source no name for a request without an envelope", async () => {
    const { ctx, names } = recording();
    expect(await sourceOfCapture(ctx)).toContain("fallback");
    expect(names.length).toBeGreaterThan(0);
    expect(names.every((name) => name === undefined)).toBe(true);
  });
});
