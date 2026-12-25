import { describe, expect, it } from "vitest";
import { SYNC_TOOL_HEADER, SYNC_TOOLS, syncToolOf } from "../src/index.ts";

// Which AI tool syncs (row 12, plan to 2027-01-19): the client's name from the MCP protocol maps
// to a fixed list, and only the list's word ever leaves the device.

describe("syncToolOf", () => {
  it("names the tools by what their MCP clients call themselves", () => {
    expect(syncToolOf("claude-code")).toBe("claude-code");
    expect(syncToolOf("codex-mcp-client")).toBe("codex");
    expect(syncToolOf("claude-ai")).toBe("claude");
    expect(syncToolOf("openai-mcp")).toBe("chatgpt");
  });

  it("counts any other name as other, a look-alike included", () => {
    for (const name of ["Cursor", "", "openai-mcp (Codex)", "claude-code\nx", "sync:codex"]) {
      expect(syncToolOf(name), name).toBe("other");
    }
  });

  it("has a fixed list and its own header", () => {
    expect(SYNC_TOOLS).toEqual(["claude-code", "codex", "claude", "chatgpt", "other"]);
    expect(SYNC_TOOL_HEADER).toBe("x-upstairs-tool");
  });
});
