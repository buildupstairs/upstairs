import { copy } from "../copy.ts";
import { readCredentials, removeCredential, serverOrigin } from "../credentials.ts";
import type { Io } from "../io.ts";
import { printable } from "../zip.ts";
import { refuseCredentials, revoke } from "./login.ts";

// `npx upstairs logout` (call 349): revokes this device's token on the server, then deletes it
// from the credentials file. Offline, or when the server does not answer as expected, it still
// deletes the token here, says that the server's copy works until the founder signs the device
// out on the devices page, and exits 1. No line prints the token.

export async function logoutWith(args: string[], io: Io): Promise<number> {
  const [extra] = args;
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
  const credential = read.servers[origin];
  if (credential === undefined) {
    io.out(copy.logout.notSignedIn(host));
    return 0;
  }

  const revoked = await revoke(io, origin, credential.token);
  await removeCredential(io.env, origin);
  if (revoked) {
    io.out(copy.logout.done(host));
    return 0;
  }
  io.out(copy.logout.localOnly);
  io.err(copy.logout.serverCopyStays(host, `${origin}/v2/settings/devices`));
  return 1;
}

export const logout = (args: string[], io: Io): Promise<number> => logoutWith(args, io);
