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
