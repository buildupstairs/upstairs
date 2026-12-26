// Which AI tool syncs (row 12 of the plan to 2027-01-19), as a count only. `upstairs mcp` maps
// the client's name from the MCP protocol to one word of a fixed list and sends that word, never
// the name; /api/sync accepts the list's words only.

/** The header a sync request of `upstairs mcp` carries; a sync by hand sends none. */
export const SYNC_TOOL_HEADER = "x-upstairs-tool";

export const SYNC_TOOLS = ["claude-code", "codex", "claude", "chatgpt", "other"] as const;
export type SyncTool = (typeof SYNC_TOOLS)[number];

/** What a sync's row in tool_calls is named: this prefix and the tool. No MCP tool starts so. */
export const SYNC_TOOL_ROW_PREFIX = "sync:";

/** What each tool's MCP client calls itself, compared whole. */
const CLIENT_NAMES: ReadonlyMap<string, SyncTool> = new Map([
  ["claude-code", "claude-code"],
  ["codex-mcp-client", "codex"],
  ["claude-ai", "claude"],
  ["openai-mcp", "chatgpt"],
]);

export function syncToolOf(clientName: string): SyncTool {
  return CLIENT_NAMES.get(clientName) ?? "other";
}

export type ToolNames = Readonly<Record<Exclude<SyncTool, "other">, string>>;

/** One client's name as the founder knows the tool: its own word from the fixed list counts too. */
function clientLabel(client: string, names: ToolNames): string {
  const tool = SYNC_TOOLS.find((t) => t === client) ?? syncToolOf(client);
  return tool === "other" ? client : names[tool];
}

/**
 * Who a source says it was, as the founder knows the tool: "claude-code" reads "Claude Code", and
 * "Claude Code (claude-code)" too. An agent before it and a source after it stay, and so does a
 * client's name that is not its label's own: provenance hides nothing (principle 7). The Desk and
 * `upstairs week` both read it here, each with the names from its own copy file.
 */
export function toolNameOf(source: string, names: ToolNames): string {
  const parts = /^((?:[a-z0-9-]+ via )?)([^,]+)(.*)$/su.exec(source);
  if (parts === null) return source;
  const [, agent = "", client = "", rest = ""] = parts;
  const labelled = /^(.+) \((.+)\)$/u.exec(client);
  const named =
    labelled?.[1] !== undefined && clientLabel(labelled[2] ?? "", names) === labelled[1]
      ? labelled[1]
      : clientLabel(client, names);
  return `${agent}${named}${rest}`;
}
