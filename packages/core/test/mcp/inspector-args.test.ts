import { isAbsolute } from "node:path";
import { describe, expect, it } from "vitest";
import { inspectorArgs } from "./inspector.ts";

// pnpm mcp:inspect starts `upstairs mcp` through the Inspector, which passes a stdio server the
// SDK's default environment (HOME included). The arguments must keep the server signed out.

const STDIO = {
  transport: "stdio",
  command: "node",
  args: ["cli.js", "mcp", "--root", "/tmp/x"],
  cwd: "/tmp/x",
} as const;
const LIST = { method: "tools/list" } as const;

describe("inspectorArgs", () => {
  it("gives a stdio server an empty config folder and a dead server address", () => {
    const args = inspectorArgs(STDIO, "modern", LIST);
    const envs = args.flatMap((a, i) => (args[i - 1] === "-e" ? [a] : []));
    const config = envs
      .find((e) => e.startsWith("XDG_CONFIG_HOME="))
      ?.slice("XDG_CONFIG_HOME=".length);
    expect(config !== undefined && isAbsolute(config)).toBe(true);
    expect(envs).toContain("UPSTAIRS_URL=http://localhost:9");
    expect(envs).toHaveLength(2);
    // Both come before the command, so the Inspector reads them as its own options.
    expect(args.lastIndexOf("-e")).toBeLessThan(args.indexOf("--cwd"));
    expect(args.slice(args.indexOf("--cwd"))).toEqual(["--cwd", "/tmp/x", "node", ...STDIO.args]);
  });

  it("a fresh folder for each run", () => {
    const folder = (): string | undefined =>
      inspectorArgs(STDIO, "modern", LIST).find((a) => a.startsWith("XDG_CONFIG_HOME="));
    expect(folder()).not.toBe(folder());
  });

  it("an http target takes no environment", () => {
    const args = inspectorArgs(
      { transport: "http", url: "http://localhost:3000/mcp" },
      "modern",
      LIST,
    );
    expect(args).not.toContain("-e");
  });
});
