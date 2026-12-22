import { chmod, lstat, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  credentialsPath,
  readCredentials,
  removeCredential,
  saveCredential,
  signIns,
  serverOrigin,
  type Credential,
} from "../src/credentials.ts";
import { tempDir } from "./helpers.ts";

// The CLI's credentials file (call 349): one token per server origin, outside the project, in
// $XDG_CONFIG_HOME/upstairs/credentials.json or ~/.config/upstairs/credentials.json, mode 0600.
// The CLI refuses a file another user could read. The tokens here are made up.

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

async function home(): Promise<string> {
  const dir = await tempDir();
  dirs.push(dir);
  return dir;
}

const credential = (token = "dG9rZW4tZm9yLXRoZS11bml0LXRlc3Qtb25seS1ub3Q"): Credential => ({
  token,
  companyId: "ad516070-8e92-43a4-aebf-3a4b5c6d7e8f",
  companyName: "Lumen",
  label: "laptop",
  createdAt: "2026-11-21T09:00:00.000Z",
});

const mode = async (path: string) => (await lstat(path)).mode & 0o777;

describe("where the file sits", () => {
  it("in $XDG_CONFIG_HOME/upstairs, else in ~/.config/upstairs", async () => {
    expect(credentialsPath({ XDG_CONFIG_HOME: "/x/config", HOME: "/home/f" })).toBe(
      join("/x/config", "upstairs", "credentials.json"),
    );
    expect(credentialsPath({ HOME: "/home/f" })).toBe(
      join("/home/f", ".config", "upstairs", "credentials.json"),
    );
    // A relative or empty XDG_CONFIG_HOME is ignored, as the XDG spec says.
    expect(credentialsPath({ XDG_CONFIG_HOME: "config", HOME: "/home/f" })).toBe(
      join("/home/f", ".config", "upstairs", "credentials.json"),
    );
    expect(credentialsPath({ XDG_CONFIG_HOME: "", HOME: "/home/f" })).toBe(
      join("/home/f", ".config", "upstairs", "credentials.json"),
    );
  });
});

describe("the server's origin", () => {
  it("is https://buildupstairs.com unless UPSTAIRS_URL names another", () => {
    expect(serverOrigin({})).toBe("https://buildupstairs.com");
    expect(serverOrigin({ UPSTAIRS_URL: "" })).toBe("https://buildupstairs.com");
    expect(serverOrigin({ UPSTAIRS_URL: "https://staging.example.com/" })).toBe(
      "https://staging.example.com",
    );
    expect(serverOrigin({ UPSTAIRS_URL: "https://staging.example.com:8443" })).toBe(
      "https://staging.example.com:8443",
    );
  });

  it("takes http for localhost and 127.0.0.1 only", () => {
    expect(serverOrigin({ UPSTAIRS_URL: "http://localhost:3000" })).toBe("http://localhost:3000");
    expect(serverOrigin({ UPSTAIRS_URL: "http://127.0.0.1:3000" })).toBe("http://127.0.0.1:3000");
    for (const bad of [
      "http://example.com",
      "http://localhost.example.com",
      "http://127.0.0.2:3000",
      "http://[::1]:3000",
      "http://0.0.0.0:3000",
      "ftp://localhost",
      "https://user:pw@example.com",
      "https://example.com/app",
      "https://example.com/?a=1",
      "https://example.com/#x",
      "not a url",
    ]) {
      expect(serverOrigin({ UPSTAIRS_URL: bad }), bad).toBeUndefined();
    }
  });
});

describe("writing and reading", () => {
  it("writes the file with mode 0600 in a folder with mode 0700, keyed by origin", async () => {
    const dir = await home();
    const env = { XDG_CONFIG_HOME: dir };
    const old = process.umask(0);
    try {
      await saveCredential(env, "https://buildupstairs.com", credential());
      await saveCredential(env, "http://localhost:3000", credential("b".repeat(43)));
    } finally {
      process.umask(old);
    }
    const path = credentialsPath(env);
    expect(await mode(path)).toBe(0o600);
    expect(await mode(join(dir, "upstairs"))).toBe(0o700);
    const json = JSON.parse(await readFile(path, "utf8")) as {
      version: number;
      servers: Record<string, Credential>;
    };
    expect(json.version).toBe(1);
    expect(Object.keys(json.servers).sort()).toEqual([
      "http://localhost:3000",
      "https://buildupstairs.com",
    ]);
    const read = await readCredentials(env);
    if (!read.ok) throw new Error(read.reason);
    expect(read.servers["https://buildupstairs.com"]).toEqual(credential());
    expect(read.servers["http://localhost:3000"]?.token).toBe("b".repeat(43));
  });

  it("reads no file as no credential", async () => {
    const read = await readCredentials({ XDG_CONFIG_HOME: await home() });
    expect(read).toEqual({ ok: true, servers: {}, more: {} });
  });

  it("removes one origin, and the file with the last", async () => {
    const dir = await home();
    const env = { XDG_CONFIG_HOME: dir };
    await saveCredential(env, "https://buildupstairs.com", credential());
    await saveCredential(env, "http://localhost:3000", credential());
    await removeCredential(env, "http://localhost:3000", credential().companyId);
    const read = await readCredentials(env);
    if (!read.ok) throw new Error(read.reason);
    expect(Object.keys(read.servers)).toEqual(["https://buildupstairs.com"]);
    await removeCredential(env, "https://buildupstairs.com", credential().companyId);
    await expect(lstat(credentialsPath(env))).rejects.toThrow();
    // Removing what is not there is fine.
    await removeCredential(env, "https://buildupstairs.com", credential().companyId);
  });
});

describe("two companies on one computer", () => {
  const ORIGIN = "https://buildupstairs.com";
  const harbor = { ...credential("h".repeat(43)), companyId: "harbor", companyName: "Harbor" };

  it("keeps both, the last sign-in first, where an older CLI looks for it", async () => {
    const env = { XDG_CONFIG_HOME: await home() };
    await saveCredential(env, ORIGIN, credential());
    // One sign-in is the file every version of the CLI writes.
    const alone = JSON.parse(await readFile(credentialsPath(env), "utf8")) as object;
    expect(Object.keys(alone)).toEqual(["version", "servers"]);
    await saveCredential(env, ORIGIN, harbor);
    const read = await readCredentials(env);
    if (!read.ok) throw new Error(read.reason);
    expect(signIns(read, ORIGIN)).toEqual([harbor, credential()]);
    expect(read.servers[ORIGIN]).toEqual(harbor);
    expect(await mode(credentialsPath(env))).toBe(0o600);
  });

  it("replaces a company's own sign-in only, and removes one of them only", async () => {
    const env = { XDG_CONFIG_HOME: await home() };
    await saveCredential(env, ORIGIN, credential());
    await saveCredential(env, ORIGIN, harbor);
    await saveCredential(env, ORIGIN, credential("n".repeat(43)));
    let read = await readCredentials(env);
    if (!read.ok) throw new Error(read.reason);
    expect(signIns(read, ORIGIN).map((c) => c.token[0])).toEqual(["n", "h"]);
    await removeCredential(env, ORIGIN, credential().companyId);
    read = await readCredentials(env);
    if (!read.ok) throw new Error(read.reason);
    expect(signIns(read, ORIGIN)).toEqual([harbor]);
  });
});

describe("refusing an unsafe file", () => {
  async function written(fileMode: number): Promise<Record<string, string>> {
    const dir = await home();
    const env = { XDG_CONFIG_HOME: dir };
    await saveCredential(env, "https://buildupstairs.com", credential());
    await chmod(credentialsPath(env), fileMode);
    return env;
  }

  it("refuses a file another user can read or write", async () => {
    for (const fileMode of [0o644, 0o640, 0o604, 0o620, 0o602, 0o666]) {
      const env = await written(fileMode);
      expect(await readCredentials(env), fileMode.toString(8)).toEqual({
        ok: false,
        reason: "insecure",
        path: credentialsPath(env),
      });
    }
  });

  it("does not write over an unsafe file", async () => {
    const env = await written(0o644);
    await expect(saveCredential(env, "http://localhost:3000", credential())).rejects.toThrow(
      /credentials/,
    );
    await expect(
      removeCredential(env, "https://buildupstairs.com", credential().companyId),
    ).rejects.toThrow(/credentials/);
    expect(await mode(credentialsPath(env))).toBe(0o644);
  });

  it("refuses a folder others can write to", async () => {
    const env = await written(0o600);
    await chmod(join(env.XDG_CONFIG_HOME ?? "", "upstairs"), 0o777);
    expect((await readCredentials(env)).ok).toBe(false);
  });

  it("refuses a symlink and a folder in the file's place", async () => {
    const dir = await home();
    const env = { XDG_CONFIG_HOME: dir };
    await mkdir(join(dir, "upstairs"), { mode: 0o700 });
    const target = join(dir, "elsewhere.json");
    await writeFile(target, JSON.stringify({ version: 1, servers: {} }), { mode: 0o600 });
    await symlink(target, credentialsPath(env));
    expect(await readCredentials(env)).toMatchObject({ ok: false, reason: "not_a_file" });

    const other = { XDG_CONFIG_HOME: await home() };
    await mkdir(credentialsPath(other), { recursive: true });
    expect(await readCredentials(other)).toMatchObject({ ok: false, reason: "not_a_file" });
  });

  it("refuses a file it cannot read as credentials, without printing it", async () => {
    const dir = await home();
    const env = { XDG_CONFIG_HOME: dir };
    await mkdir(join(dir, "upstairs"), { mode: 0o700 });
    for (const text of [
      "not json",
      JSON.stringify({ version: 2, servers: {} }),
      JSON.stringify({ version: 1, servers: { "https://x.example": { token: "short" } } }),
    ]) {
      await writeFile(credentialsPath(env), text, { mode: 0o600 });
      const read = await readCredentials(env);
      expect(read).toMatchObject({ ok: false, reason: "unreadable" });
      expect(JSON.stringify(read)).not.toContain("short");
    }
  });
});
