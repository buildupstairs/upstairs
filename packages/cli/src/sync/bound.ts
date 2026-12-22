import { BASE_FILE, parseSyncFile, SYNC_FILE } from "@upstairs/core";
import type { Credential } from "../credentials.ts";
import { parsePending, PENDING_FILE } from "./pending.ts";
import { readStateFile } from "./state-files.ts";

// Whose folder this is. A folder belongs to the company it was synced with, and only that
// company's sign-in may sync it. The company names kept at sign-in say nothing: a new account's
// company is called the same as every other's until its first import. So a folder that was never
// synced is matched with the Desks themselves (engine.ts).

/**
 * The company this folder is synced with on this computer: from `.upstairs/sync.json`, or, before
 * a first sync was answered, from the round it was sent in. `none` for a folder that was never
 * synced here (a fresh clone too, since `.upstairs/` is git-ignored), and `broken` when a sync
 * left its state here but the file that names the company is gone or does not read: such a folder
 * has a company, so it never counts as new.
 */
export type Owner =
  { kind: "company"; id: string; origin: string } | { kind: "none" } | { kind: "broken" };

export async function folderOwner(root: string): Promise<Owner> {
  const synced = await readStateFile(root, SYNC_FILE);
  if (synced !== undefined) {
    const file = synced === "not_a_file" ? undefined : parseSyncFile(synced);
    if (!file?.ok) return { kind: "broken" };
    return { kind: "company", id: file.value.company_id, origin: file.value.origin };
  }
  // A sync writes the base before sync.json and drops the round last, so after a stop between
  // them the round still names the company.
  const sent = await readStateFile(root, PENDING_FILE);
  const pending = sent === undefined || sent === "not_a_file" ? null : parsePending(sent);
  if (pending !== null) return { kind: "company", id: pending.company_id, origin: pending.origin };
  const base = await readStateFile(root, BASE_FILE);
  const left = [sent, base].some((text) => text !== undefined && text !== "not_a_file");
  return { kind: left ? "broken" : "none" };
}

/** The sign-in of the folder's own company, or undefined when this device has none. */
export function ownSignIn(owner: Owner, list: Credential[]): Credential | undefined {
  return owner.kind === "company" ? list.find((c) => c.companyId === owner.id) : undefined;
}

const plain = (name: string): string =>
  name.normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase();

/** Whether two company names are the same but for case and spaces. */
export const sameName = (a: string, b: string): boolean => plain(a) === plain(b);
