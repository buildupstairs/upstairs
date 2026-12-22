import { copy } from "../copy.ts";
import { readCredentials, serverOrigin, signIns, type CredentialsRead } from "../credentials.ts";
import type { Io } from "../io.ts";
import { oneLine } from "../text.ts";
import { printable } from "../zip.ts";

// The sync after a write of `upstairs desk` or `upstairs parked` (call 358): when this device is
// signed in, the one sync `upstairs mcp` runs after a write tool (mcp-sync.ts), with every line
// on stderr and never a failed command. Signed out, it reads only the credentials file and loads
// neither the sync engine nor the MCP SDK, so a Free founder's command makes no network call
// (spec 7.2, decision 145).

/** Why the credentials file was not used, as login says it. */
export function credentialsLine(read: Extract<CredentialsRead, { ok: false }>): string {
  const c = copy.credentials;
  const path = printable(read.path);
  if (read.reason === "insecure") return c.insecure(path);
  return read.reason === "not_a_file" ? c.notAFile(path) : c.unreadable(path);
}

/**
 * Whether this device holds a token for the server, from the credentials file alone. A file it
 * cannot use is one line, worded by `failed`, and no sync. An UPSTAIRS_URL that is no server's
 * origin is no sync, without a line.
 */
export async function signedInHere(io: Io, failed: (reason: string) => string): Promise<boolean> {
  const origin = serverOrigin(io.env);
  if (origin === undefined) return false;
  let read;
  try {
    read = await readCredentials(io.env);
  } catch {
    return false;
  }
  if (!read.ok) {
    io.err(failed(credentialsLine(read)));
    return false;
  }
  return signIns(read, origin).length > 0;
}

/**
 * Whether a write's sync will run: this device is signed in (`signedInHere`, with the write's
 * wording). Never throws; a failure is one line and no sync.
 */
export async function syncsAfterWrite(
  io: Io,
  failed: (reason: string) => string = copy.sync.afterWriteFailed,
): Promise<boolean> {
  try {
    return await signedInHere(io, failed);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    io.err(failed(oneLine(message)));
    return false;
  }
}

/**
 * Syncs the project at `root` after a write when this device is signed in; never throws.
 * `signedIn` is `syncsAfterWrite`'s answer when the caller asked already, so the credentials
 * file is read and its line printed once. `failed` words a failure (an undo's differs, because
 * nothing was saved in upstairs/). True when a sync ran and went through.
 */
export async function syncAfterWrite(
  root: string,
  io: Io,
  signedIn?: boolean,
  failed: (reason: string) => string = copy.sync.afterWriteFailed,
): Promise<boolean> {
  try {
    if (!(signedIn ?? (await signedInHere(io, failed)))) return false;
    // Loaded only now: the engine reaches the network and core's MCP module.
    const { syncOnce } = await import("./mcp-sync.ts");
    return await syncOnce(root, io, failed);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    io.err(failed(oneLine(message)));
    return false;
  }
}
