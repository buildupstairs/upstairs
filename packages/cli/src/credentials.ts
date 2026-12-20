import { randomBytes } from "node:crypto";
import { chmod, lstat, mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { z } from "zod";
import type { Io } from "./io.ts";
import { hasCode } from "./skills.ts";

// The CLI's token for sync (call 349): one per server origin, in
// $XDG_CONFIG_HOME/upstairs/credentials.json, or ~/.config/upstairs/credentials.json, outside
// every project, never in upstairs/ or .upstairs/. The file has mode 0600 and its folder 0700;
// the CLI refuses a file another user could read or write, a folder others can write to, a
// symlink, and a file it cannot read as credentials, and never prints what the file holds.
// On Windows the mode bits say nothing, so the checks of the mode are left out there.

const DEFAULT_URL = "https://buildupstairs.com";
/** Hosts that may use plain http, so a local web app can sign the CLI in. */
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1"]);
const CHECK_MODES = process.platform !== "win32";

const credentialSchema = z.object({
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  companyId: z.string().min(1).max(64),
  companyName: z.string().max(200).nullable(),
  label: z.string().max(200),
  createdAt: z.string().max(64),
});

export type Credential = z.infer<typeof credentialSchema>;

const fileSchema = z.object({
  version: z.literal(1),
  servers: z.record(z.string().max(300), credentialSchema),
});

export type CredentialsRead =
  | { ok: true; servers: Record<string, Credential> }
  | { ok: false; reason: "insecure" | "not_a_file" | "unreadable"; path: string };

/** The file's path: $XDG_CONFIG_HOME when it is absolute, else ~/.config. */
export function credentialsPath(env: Io["env"]): string {
  const xdg = env.XDG_CONFIG_HOME;
  const base =
    xdg !== undefined && xdg !== "" && isAbsolute(xdg)
      ? xdg
      : join(env.HOME !== undefined && env.HOME !== "" ? env.HOME : homedir(), ".config");
  return join(base, "upstairs", "credentials.json");
}

/**
 * The server's origin, such as `https://buildupstairs.com`: UPSTAIRS_URL, or the default when
 * it is unset or empty. Undefined when UPSTAIRS_URL is not https (http only for localhost and
 * 127.0.0.1), or carries a user, a path, a query or a fragment.
 */
export function serverOrigin(env: Io["env"]): string | undefined {
  const raw =
    env.UPSTAIRS_URL === undefined || env.UPSTAIRS_URL === "" ? DEFAULT_URL : env.UPSTAIRS_URL;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return undefined;
  }
  const secure =
    url.protocol === "https:" || (url.protocol === "http:" && LOCAL_HOSTS.has(url.hostname));
  if (!secure || url.username !== "" || url.password !== "") return undefined;
  if (url.pathname !== "/" || url.search !== "" || url.hash !== "") return undefined;
  return url.origin;
}

/** True when another user could read or change the entry, or it is not the user's own. */
function unsafe(info: { mode: number; uid: number }, bits: number): boolean {
  if (!CHECK_MODES) return false;
  const own = typeof process.getuid === "function" ? process.getuid() : info.uid;
  return (info.mode & bits) !== 0 || info.uid !== own;
}

/** Reads the file. No file is no credential. */
export async function readCredentials(env: Io["env"]): Promise<CredentialsRead> {
  const path = credentialsPath(env);
  const refused = (reason: "insecure" | "not_a_file" | "unreadable"): CredentialsRead => ({
    ok: false,
    reason,
    path,
  });
  try {
    const folder = await lstat(dirname(path));
    if (!folder.isDirectory()) return refused("not_a_file");
    if (unsafe(folder, 0o022)) return refused("insecure");
  } catch (error) {
    if (hasCode(error, "ENOENT")) return { ok: true, servers: {} };
    throw error;
  }
  let text: string;
  try {
    const info = await lstat(path);
    if (!info.isFile()) return refused("not_a_file");
    if (unsafe(info, 0o077)) return refused("insecure");
    text = await readFile(path, "utf8");
  } catch (error) {
    if (hasCode(error, "ENOENT")) return { ok: true, servers: {} };
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return refused("unreadable");
  }
  const file = fileSchema.safeParse(parsed);
  if (!file.success) return refused("unreadable");
  return { ok: true, servers: file.data.servers };
}

/** Thrown when the file is unsafe or unreadable; the message names the path, never content. */
export class CredentialsRefused extends Error {
  readonly reason: "insecure" | "not_a_file" | "unreadable";
  readonly path: string;

  constructor(reason: "insecure" | "not_a_file" | "unreadable", path: string) {
    super(`the credentials file ${path} is ${reason.replace(/_/g, " ")}`);
    this.name = "CredentialsRefused";
    this.reason = reason;
    this.path = path;
  }
}

async function current(env: Io["env"]): Promise<Record<string, Credential>> {
  const read = await readCredentials(env);
  if (!read.ok) throw new CredentialsRefused(read.reason, read.path);
  return read.servers;
}

/**
 * Writes the servers whole: a new file with mode 0600 next to the old one, then a rename over
 * it, so a reader never sees half a file and the token never sits in a file with wider rights.
 * No server left removes the file.
 */
async function write(env: Io["env"], servers: Record<string, Credential>): Promise<void> {
  const path = credentialsPath(env);
  if (Object.keys(servers).length === 0) {
    await rm(path, { force: true });
    return;
  }
  const folder = dirname(path);
  await mkdir(folder, { recursive: true, mode: 0o700 });
  if (CHECK_MODES) await chmod(folder, 0o700);
  const temporary = join(folder, `.credentials-${randomBytes(6).toString("hex")}.tmp`);
  const handle = await open(temporary, "wx", 0o600);
  try {
    await handle.writeFile(`${JSON.stringify({ version: 1, servers }, null, 2)}\n`, "utf8");
    if (CHECK_MODES) await handle.chmod(0o600);
    await handle.sync();
  } catch (error) {
    await handle.close();
    await rm(temporary, { force: true });
    throw error;
  }
  await handle.close();
  await rename(temporary, path);
}

/** Keeps the token for this origin, replacing the one before. */
export async function saveCredential(
  env: Io["env"],
  origin: string,
  credential: Credential,
): Promise<void> {
  const servers = await current(env);
  await write(env, { ...servers, [origin]: credential });
}

/** Deletes the token for this origin; the file goes with the last one. */
export async function removeCredential(env: Io["env"], origin: string): Promise<void> {
  const servers = await current(env);
  if (!Object.hasOwn(servers, origin)) return;
  const rest = Object.fromEntries(Object.entries(servers).filter(([key]) => key !== origin));
  await write(env, rest);
}
