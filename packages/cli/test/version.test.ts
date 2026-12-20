import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CLI_VERSION_HEADER } from "@upstairs/core";
import pkg from "../package.json" with { type: "json" };
import { saveCredential } from "../src/credentials.ts";
import { copy } from "../src/copy.ts";
import { run } from "../src/main.ts";
import { pullState } from "../src/sync/client.ts";
import { CLI_VERSION, UpdateRequired } from "../src/version.ts";
import { makeIo, tempDir } from "./helpers.ts";

describe("cli version handshake", () => {
  it("reads the version from package.json", () => {
    expect(CLI_VERSION).toBe(pkg.version);
  });

  it("sends the header on a sync request", async () => {
    const seen: Array<string | null> = [];
    const io = makeIo("/tmp", {
      fetch: async (_url, init) => {
        seen.push(new Headers(init?.headers).get(CLI_VERSION_HEADER));
        return new Response("{}", { status: 500 });
      },
    });
    await pullState(io, "https://example.test", "tok");
    expect(seen).toEqual([CLI_VERSION]);
  });

  it("prints updateRequired and exits 1 on a 426", async () => {
    const io = makeIo("/tmp", {
      fetch: async () =>
        new Response(JSON.stringify({ error: "cli_update_required", minimum: "9.0.0" }), {
          status: 426,
        }),
    });
    await expect(pullState(io, "https://example.test", "tok")).rejects.toBeInstanceOf(
      UpdateRequired,
    );
  });

  it("login prints updateRequired and exits 1 on a 426", async () => {
    const io = makeIo("/tmp", {
      env: { UPSTAIRS_URL: "https://example.test" },
      fetch: async () => new Response("{}", { status: 426 }),
    });
    expect(await run(["login"], io)).toBe(1);
    expect(io.stderr).toEqual([copy.updateRequired]);
  });

  it("logout prints updateRequired and exits 1 on a 426", async () => {
    const config = await tempDir();
    const io = makeIo("/tmp", {
      env: { UPSTAIRS_URL: "https://example.test", XDG_CONFIG_HOME: config },
      fetch: async () => new Response("{}", { status: 426 }),
    });
    await saveCredential(io.env, "https://example.test", {
      token: "dG9rZW4tZm9yLXRoZS11bml0LXRlc3Qtb25seS1ub3Q",
      companyId: "00000000-0000-4000-8000-000000000001",
      companyName: "Lumen",
      label: "laptop",
      createdAt: "2026-11-21T09:00:00.000Z",
    });
    expect(await run(["logout"], io)).toBe(1);
    expect(io.stderr).toEqual([copy.updateRequired]);
    await rm(config, { recursive: true, force: true });
  });

  it("init --from prints updateRequired and exits 1 on a 426", async () => {
    const root = await mkdtemp(join(tmpdir(), "upstairs-cli-init-"));
    const io = makeIo(root, { fetch: async () => new Response("{}", { status: 426 }) });
    expect(await run(["init", "--from", "abc123"], io)).toBe(1);
    expect(io.stderr).toEqual([copy.updateRequired]);
    await rm(root, { recursive: true, force: true });
  });
});
