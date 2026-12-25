import { copy } from "../copy.ts";
import { readCredentials, serverOrigin, signIns } from "../credentials.ts";
import type { Io } from "../io.ts";
import { credentialsLine } from "./after-write.ts";
import { folderOwner, ownSignIn } from "./bound.ts";

/** Where a folder's own Desk is asked, or the line that says why this device cannot. */
export type OwnDesk =
  { kind: "ok"; origin: string; host: string; token: string } | { kind: "refused"; line: string };

/**
 * The Desk of the company this folder has synced with, through the sign-in of that very company:
 * the same number can be another company's decision. Reads files only and makes no request.
 */
export async function ownDesk(root: string, io: Io): Promise<OwnDesk> {
  const refused = (line: string): OwnDesk => ({ kind: "refused", line });
  const origin = serverOrigin(io.env);
  if (origin === undefined) return refused(copy.login.badUrl);
  const host = new URL(origin).host;
  const read = await readCredentials(io.env);
  if (!read.ok) return refused(credentialsLine(read));
  const list = signIns(read, origin);
  if (list.length === 0) return refused(copy.sync.signedOut(host));
  const owner = await folderOwner(root);
  if (owner.kind !== "company") return refused(copy.sync.ownerUnknown);
  if (owner.origin !== origin) {
    return refused(copy.sync.otherServer(new URL(owner.origin).host, host));
  }
  const credential = ownSignIn(owner, list);
  if (credential === undefined) return refused(copy.sync.otherCompany(undefined));
  return { kind: "ok", origin, host, token: credential.token };
}
