import { chmod, lstat, readFile, rm } from "node:fs/promises";
import { afterEach, describe, expect, it } from "vitest";
import { loginWith } from "../src/commands/login.ts";
import { logoutWith } from "../src/commands/logout.ts";
import { copy } from "../src/copy.ts";
import { credentialsPath, readCredentials, saveCredential } from "../src/credentials.ts";
import { run } from "../src/main.ts";
import { makeIo, tempDir, type TestIo } from "./helpers.ts";

// `npx upstairs login` and `npx upstairs logout` (calls 348 and 349) against a fake server:
// the device routes as fetch answers, a clock that the fake sleep moves on. The codes and the
// token are made up; no line the CLI prints may hold the device code or the token.

const DEVICE_CODE = "ZGV2aWNlLWNvZGUtZm9yLXRoZS11bml0LXRlc3Qtb25";
const TOKEN = "dG9rZW4tZm9yLXRoZS11bml0LXRlc3Qtb25seS1ub3Q";
const COMPANY = "ad516070-8e92-43a4-aebf-3a4b5c6d7e8f";
const ORIGIN = "https://buildupstairs.com";

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

async function dir(): Promise<string> {
  const d = await tempDir();
  dirs.push(d);
  return d;
}

type Seen = { method: string; url: string; body: string | null; authorization: string | null };

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const START = { device_code: DEVICE_CODE, user_code: "WDJB-MJHT", expires_in: 600, interval: 5 };

/**
 * A fake server: the start answers `start`, each poll the next of `polls` (the last repeats),
 * the revoke `revoke`. A string answer throws as a network failure.
 */
function server(opts: {
  start?: Response | "offline";
  polls?: (Response | "offline")[];
  revoke?: Response | "offline";
}) {
  const seen: Seen[] = [];
  const polls = [...(opts.polls ?? [])];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    const headers = new Headers(init?.headers);
    seen.push({
      method: init?.method ?? "GET",
      url,
      body: typeof init?.body === "string" ? init.body : null,
      authorization: headers.get("authorization"),
    });
    let answer: Response | "offline" | undefined;
    if (url.endsWith("/api/cli/device")) answer = opts.start ?? json(200, START);
    else if (url.endsWith("/api/cli/token") && init?.method === "DELETE") {
      answer = opts.revoke ?? new Response(null, { status: 204 });
    } else if (url.endsWith("/api/cli/token")) {
      answer = polls.length > 1 ? polls.shift() : polls[0];
    }
    if (answer === undefined) throw new Error(`unexpected request ${url}`);
    if (answer === "offline") throw new TypeError("fetch failed");
    return answer.clone();
  };
  return { fetch, seen };
}

/** An Io on a clock that only the fake sleep moves, and its sleeps. */
function world(fetch: typeof globalThis.fetch, env: Record<string, string>) {
  let now = Date.parse("2026-11-21T09:00:00Z");
  const sleeps: number[] = [];
  const io = makeIo("/", { fetch, env, now: () => new Date(now) });
  const deps = {
    sleep: async (ms: number) => {
      sleeps.push(ms);
      now += ms;
    },
    hostname: () => "laptop",
  };
  return { io, deps, sleeps };
}

function noSecret(io: TestIo): void {
  const text = [...io.stdout, ...io.stderr].join("\n");
  expect(text).not.toContain(DEVICE_CODE);
  expect(text).not.toContain(TOKEN);
}

const allowed = json(200, {
  status: "allowed",
  token: TOKEN,
  company: { id: COMPANY, name: "Lumen" },
});

describe("upstairs login", () => {
  it("prints the code, polls every 5 seconds and keeps the token once allowed", async () => {
    const config = await dir();
    const { fetch, seen } = server({
      polls: [json(200, { status: "pending" }), json(200, { status: "pending" }), allowed],
    });
    const { io, deps, sleeps } = world(fetch, { XDG_CONFIG_HOME: config });
    expect(await loginWith([], io, deps)).toBe(0);

    expect(io.stdout[0]).toBe(
      "Open https://buildupstairs.com/device and enter the code WDJB-MJHT. The code works for 10 minutes.",
    );
    expect(io.stdout).toContain(copy.login.link("https://buildupstairs.com/device?code=WDJBMJHT"));
    expect(io.stdout.at(-1)).toBe(
      "Signed in to Lumen on this device. Run npx upstairs sync to sync your files with your Desk.",
    );
    expect(sleeps).toEqual([5000, 5000, 5000]);

    // The start sends the device's name; each poll sends the device code in the body, never
    // in the URL.
    expect(seen[0]).toMatchObject({ method: "POST", url: `${ORIGIN}/api/cli/device` });
    expect(JSON.parse(seen[0]?.body ?? "{}")).toEqual({ label: "laptop" });
    for (const poll of seen.slice(1)) {
      expect(poll).toMatchObject({ method: "POST", url: `${ORIGIN}/api/cli/token` });
      expect(poll.url).not.toContain(DEVICE_CODE);
      expect(JSON.parse(poll.body ?? "{}")).toEqual({ device_code: DEVICE_CODE });
    }

    const env = { XDG_CONFIG_HOME: config };
    expect((await lstat(credentialsPath(env))).mode & 0o777).toBe(0o600);
    const read = await readCredentials(env);
    if (!read.ok) throw new Error(read.reason);
    expect(read.servers[ORIGIN]).toMatchObject({
      token: TOKEN,
      companyId: COMPANY,
      companyName: "Lumen",
      label: "laptop",
    });
    noSecret(io);
  });

  it("waits 5 seconds longer after each slow_down and each 429", async () => {
    const { fetch } = server({
      polls: [json(200, { status: "slow_down" }), new Response(null, { status: 429 }), allowed],
    });
    const { io, deps, sleeps } = world(fetch, { XDG_CONFIG_HOME: await dir() });
    expect(await loginWith([], io, deps)).toBe(0);
    expect(sleeps).toEqual([5000, 10000, 15000]);
  });

  it("stops when the founder denies the device, and keeps nothing", async () => {
    const config = await dir();
    const { fetch } = server({ polls: [json(200, { status: "denied" })] });
    const { io, deps } = world(fetch, { XDG_CONFIG_HOME: config });
    expect(await loginWith([], io, deps)).toBe(1);
    expect(io.stderr).toEqual([copy.login.denied]);
    await expect(lstat(credentialsPath({ XDG_CONFIG_HOME: config }))).rejects.toThrow();
  });

  it("stops after the code's 10 minutes", async () => {
    const { fetch, seen } = server({ polls: [json(200, { status: "pending" })] });
    const { io, deps } = world(fetch, { XDG_CONFIG_HOME: await dir() });
    expect(await loginWith([], io, deps)).toBe(1);
    expect(io.stderr).toEqual([copy.login.expired]);
    // 120 polls of 5 seconds fit in 10 minutes.
    expect(seen.filter((s) => s.url.endsWith("/api/cli/token")).length).toBeLessThanOrEqual(120);
  });

  it("stops on expired and used answers", async () => {
    for (const [status, line] of [
      ["expired", copy.login.expired],
      ["used", copy.login.used],
    ] as const) {
      const { fetch } = server({ polls: [json(200, { status })] });
      const { io, deps } = world(fetch, { XDG_CONFIG_HOME: await dir() });
      expect(await loginWith([], io, deps)).toBe(1);
      expect(io.stderr).toEqual([line]);
    }
  });

  it("says when the server refuses more starts from this network", async () => {
    const { fetch } = server({ start: new Response(null, { status: 429 }) });
    const { io, deps } = world(fetch, { XDG_CONFIG_HOME: await dir() });
    expect(await loginWith([], io, deps)).toBe(1);
    expect(io.stderr).toEqual([copy.login.tooManyStarts]);
  });

  it("says when it cannot reach the server, and when an answer is not one it knows", async () => {
    const offline = server({ start: "offline" });
    const a = world(offline.fetch, { XDG_CONFIG_HOME: await dir() });
    expect(await loginWith([], a.io, a.deps)).toBe(1);
    expect(a.io.stderr).toEqual([copy.login.unreachable("buildupstairs.com")]);

    const odd = server({ start: json(200, { device_code: "x" }) });
    const b = world(odd.fetch, { XDG_CONFIG_HOME: await dir() });
    expect(await loginWith([], b.io, b.deps)).toBe(1);
    expect(b.io.stderr).toEqual([copy.login.badAnswer("buildupstairs.com")]);

    const lost = server({ polls: ["offline"] });
    const c = world(lost.fetch, { XDG_CONFIG_HOME: await dir() });
    expect(await loginWith([], c.io, c.deps)).toBe(1);
    expect(c.io.stderr).toEqual([copy.login.unreachable("buildupstairs.com")]);
  });

  it("says when this device is signed in already, and asks nothing", async () => {
    const config = await dir();
    await saveCredential({ XDG_CONFIG_HOME: config }, ORIGIN, {
      token: TOKEN,
      companyId: COMPANY,
      companyName: "Lumen",
      label: "laptop",
      createdAt: "2026-11-21T09:00:00.000Z",
    });
    const { fetch, seen } = server({});
    const { io, deps } = world(fetch, { XDG_CONFIG_HOME: config });
    expect(await loginWith([], io, deps)).toBe(0);
    // The host, not the name stored at login, which the first sync's import can change (R4).
    expect(io.stdout).toEqual([copy.login.already("buildupstairs.com")]);
    expect(seen).toEqual([]);
    noSecret(io);
  });

  it("refuses a credentials file another user can read, before any request", async () => {
    const config = await dir();
    const env = { XDG_CONFIG_HOME: config };
    await saveCredential(env, "http://localhost:3000", {
      token: TOKEN,
      companyId: COMPANY,
      companyName: "Lumen",
      label: "laptop",
      createdAt: "2026-11-21T09:00:00.000Z",
    });
    await chmod(credentialsPath(env), 0o644);
    const { fetch, seen } = server({});
    const { io, deps } = world(fetch, env);
    expect(await loginWith([], io, deps)).toBe(1);
    expect(io.stderr).toEqual([copy.credentials.insecure(credentialsPath(env))]);
    expect(seen).toEqual([]);
    noSecret(io);
  });

  it("takes UPSTAIRS_URL with http for localhost and 127.0.0.1 only", async () => {
    for (const base of ["http://localhost:3000", "http://127.0.0.1:3000"]) {
      const { fetch, seen } = server({ polls: [allowed] });
      const { io, deps } = world(fetch, { XDG_CONFIG_HOME: await dir(), UPSTAIRS_URL: base });
      expect(await loginWith([], io, deps)).toBe(0);
      expect(seen[0]?.url).toBe(`${base}/api/cli/device`);
      expect(io.stdout[0]).toContain(`${base}/device`);
    }
    for (const base of [
      "http://example.com",
      "http://localhost.example.com",
      "https://a@b.example",
    ]) {
      const { fetch, seen } = server({});
      const { io, deps } = world(fetch, { XDG_CONFIG_HOME: await dir(), UPSTAIRS_URL: base });
      expect(await loginWith([], io, deps)).toBe(2);
      expect(io.stderr).toEqual([copy.login.badUrl]);
      expect(seen).toEqual([]);
    }
  });

  it("refuses an argument", async () => {
    const { fetch, seen } = server({});
    const { io, deps } = world(fetch, { XDG_CONFIG_HOME: await dir() });
    expect(await loginWith(["now"], io, deps)).toBe(2);
    expect(io.stderr[0]).toBe(copy.unexpectedArgument("login", "now"));
    expect(seen).toEqual([]);
  });
});

describe("upstairs logout", () => {
  async function signedIn(): Promise<Record<string, string>> {
    const env = { XDG_CONFIG_HOME: await dir() };
    await saveCredential(env, ORIGIN, {
      token: TOKEN,
      companyId: COMPANY,
      companyName: "Lumen",
      label: "laptop",
      createdAt: "2026-11-21T09:00:00.000Z",
    });
    return env;
  }

  it("revokes the token on the server, then deletes it here", async () => {
    const env = await signedIn();
    const { fetch, seen } = server({});
    const io = makeIo("/", { fetch, env });
    expect(await logoutWith([], io)).toBe(0);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      method: "DELETE",
      url: `${ORIGIN}/api/cli/token`,
      authorization: `Bearer ${TOKEN}`,
    });
    expect(seen[0]?.url).not.toContain(TOKEN);
    expect(io.stdout).toEqual([copy.logout.done("buildupstairs.com")]);
    await expect(lstat(credentialsPath(env))).rejects.toThrow();
    noSecret(io);
  });

  it("names the server, not the company name stored at login (ruling R4)", async () => {
    // The first sync's import can rename the company from company.md, so the name the
    // credentials file kept at login can be stale: the founder's live check read "My company".
    const env = { XDG_CONFIG_HOME: await dir() };
    await saveCredential(env, ORIGIN, {
      token: TOKEN,
      companyId: COMPANY,
      companyName: "My company",
      label: "laptop",
      createdAt: "2026-11-21T09:00:00.000Z",
    });
    const { fetch } = server({});
    const io = makeIo("/", { fetch, env });
    expect(await logoutWith([], io)).toBe(0);
    expect(io.stdout).toEqual(["Signed out of buildupstairs.com on this device."]);
  });

  it("takes a token the server no longer knows as signed out", async () => {
    const env = await signedIn();
    const { fetch } = server({ revoke: new Response(null, { status: 401 }) });
    const io = makeIo("/", { fetch, env });
    expect(await logoutWith([], io)).toBe(0);
    await expect(lstat(credentialsPath(env))).rejects.toThrow();
  });

  it("still deletes the token when offline, and says the server copy stays", async () => {
    for (const revoke of ["offline", new Response(null, { status: 500 })] as const) {
      const env = await signedIn();
      const { fetch } = server({ revoke });
      const io = makeIo("/", { fetch, env });
      expect(await logoutWith([], io)).toBe(1);
      await expect(lstat(credentialsPath(env))).rejects.toThrow();
      expect(io.stdout).toEqual([copy.logout.localOnly]);
      expect(io.stderr).toEqual([
        copy.logout.serverCopyStays("buildupstairs.com", `${ORIGIN}/v2/settings/devices`),
      ]);
      noSecret(io);
    }
  });

  it("keeps the other servers' tokens", async () => {
    const env = await signedIn();
    await saveCredential(env, "http://localhost:3000", {
      token: "b".repeat(43),
      companyId: COMPANY,
      companyName: null,
      label: "laptop",
      createdAt: "2026-11-21T09:00:00.000Z",
    });
    const { fetch } = server({});
    expect(await logoutWith([], makeIo("/", { fetch, env }))).toBe(0);
    const text = await readFile(credentialsPath(env), "utf8");
    expect(text).toContain("http://localhost:3000");
    expect(text).not.toContain(TOKEN);
  });

  it("says so when this device is not signed in", async () => {
    const { fetch, seen } = server({});
    const io = makeIo("/", { fetch, env: { XDG_CONFIG_HOME: await dir() } });
    expect(await logoutWith([], io)).toBe(0);
    expect(io.stdout).toEqual([copy.logout.notSignedIn("buildupstairs.com")]);
    expect(seen).toEqual([]);
  });

  it("refuses a credentials file another user can read", async () => {
    const env = await signedIn();
    await chmod(credentialsPath(env), 0o640);
    const { fetch, seen } = server({});
    const io = makeIo("/", { fetch, env });
    expect(await logoutWith([], io)).toBe(1);
    expect(io.stderr).toEqual([copy.credentials.insecure(credentialsPath(env))]);
    expect(seen).toEqual([]);
  });
});

describe("the commands", () => {
  it("are in --help", async () => {
    const io = makeIo("/");
    expect(await run(["--help"], io)).toBe(0);
    const text = io.stdout.join("\n");
    expect(text).toMatch(/^ {2}login \[--another\] {2,}/m);
    expect(text).toMatch(/^ {2}logout \[--all\] {2,}/m);
  });
});
