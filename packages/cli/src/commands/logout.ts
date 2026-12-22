import { resolve } from "node:path";
import { copy } from "../copy.ts";
import { readCredentials, removeCredential, serverOrigin, signIns } from "../credentials.ts";
import type { Io } from "../io.ts";
import { findRoot } from "../root.ts";
import { folderOwner, ownSignIn } from "../sync/bound.ts";
import { printable } from "../zip.ts";
import { refuseCredentials, revoke } from "./login.ts";

// `npx upstairs logout` (call 349): revokes this device's token on the server, then deletes it
// from the credentials file. Offline, or when the server does not answer as expected, it still
// deletes the token here, says that the server's copy works until the founder signs the device
// out on the devices page, and exits 1. No line prints the token.
// With two companies signed in, it signs out the folder's own; elsewhere `--all` signs out every one.

export async function logoutWith(args: string[], io: Io): Promise<number> {
  const every = args[0] === "--all";
  const [extra] = every ? args.slice(1) : args;
  if (extra !== undefined) {
    const shown = printable(extra);
    io.err(
      extra.startsWith("-") ? copy.unknownOption(shown) : copy.unexpectedArgument("logout", shown),
    );
    io.err(copy.usage);
    return 2;
  }
  const origin = serverOrigin(io.env);
  if (origin === undefined) {
    io.err(copy.login.badUrl);
    return 2;
  }
  const host = new URL(origin).host;

  const read = await readCredentials(io.env);
  if (!read.ok) return refuseCredentials(io, read);
  const list = signIns(read, origin);
  if (list.length === 0) {
    io.out(copy.logout.notSignedIn(host));
    return 0;
  }
  let out = list;
  if (!every && list.length > 1) {
    const own = ownSignIn(await folderOwner((await findRoot(io.cwd)) ?? resolve(io.cwd)), list);
    if (own === undefined) {
      io.err(copy.logout.which(host, list.length));
      return 2;
    }
    out = [own];
  }

  let revoked = true;
  for (const credential of out) {
    if (!(await revoke(io, origin, credential.token))) revoked = false;
    await removeCredential(io.env, origin, credential.companyId);
  }
  if (revoked) {
    io.out(copy.logout.done(host));
    return 0;
  }
  io.out(copy.logout.localOnly);
  io.err(copy.logout.serverCopyStays(host, `${origin}/v2/settings/devices`));
  return 1;
}

export const logout = (args: string[], io: Io): Promise<number> => logoutWith(args, io);
