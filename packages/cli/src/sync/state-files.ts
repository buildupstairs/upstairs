import { constants } from "node:fs";
import { mkdir, open, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { SYNC_DIR } from "@upstairs/core";
import { hasCode, kindOf } from "../skills.ts";

// The files of `.upstairs/`, this machine's state (call 355): the sync's base, sync.json and
// pending.json, and the undo journal of `upstairs desk` and `upstairs parked` (call 363). The
// folder is never a link and no file in it is read through one (call 381), since a cloned repo
// can commit a link named `.upstairs` that points anywhere. Every write is whole: a temp file,
// then a rename. No network here: the commands of a Free founder use it too.

/**
 * A file of `.upstairs/` as text: undefined when it is absent, and "not_a_file" when it is a
 * link or anything but a file, which is never followed (a cloned repo can commit a link that
 * points anywhere). The read itself refuses a link that appears after the check, where the
 * system has O_NOFOLLOW.
 */
export async function readStateFile(
  root: string,
  name: string,
): Promise<string | undefined | "not_a_file"> {
  const path = join(root, SYNC_DIR, name);
  const kind = await kindOf(path);
  if (kind === "absent") return undefined;
  if (kind !== "file") return "not_a_file";
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  } catch (error) {
    if (hasCode(error, "ENOENT")) return undefined;
    if (hasCode(error, "ELOOP")) return "not_a_file";
    throw error;
  }
  try {
    return await handle.readFile("utf8");
  } finally {
    await handle.close();
  }
}

/** A file of `.upstairs/` as text, with a link or a non-file read as absent. */
export async function stateText(root: string, name: string): Promise<string | undefined> {
  const text = await readStateFile(root, name);
  return text === "not_a_file" ? undefined : text;
}

/** Thrown when `.upstairs/` turned into a link between the check and a write. */
export class StateFolderLinked extends Error {
  constructor() {
    super(".upstairs is not a folder");
    this.name = "StateFolderLinked";
  }
}

/**
 * Whether `.upstairs/` is safe to use: absent or a real folder. A link (a cloned repo can commit
 * one) would send the base copy, the whole company state, to a path the repo chooses; it is
 * never followed.
 */
export async function stateFolderSafe(root: string): Promise<boolean> {
  const kind = await kindOf(join(root, SYNC_DIR));
  return kind === "absent" || kind === "dir";
}

/** Writes a file of `.upstairs/` whole: a temp file, then a rename. */
export async function writeSyncFile(root: string, name: string, text: string): Promise<void> {
  const dir = join(root, SYNC_DIR);
  // Checked again right before the write, in case the folder changed since the round began.
  if (!(await stateFolderSafe(root))) throw new StateFolderLinked();
  await mkdir(dir, { recursive: true });
  const target = join(dir, name);
  // A link in the file's place is not read; the rename below replaces the link itself.
  if ((await stateText(root, name)) === text) return;
  const temp = `${target}.tmp-${process.pid}-${randomBytes(4).toString("hex")}`;
  await writeFile(temp, text, { encoding: "utf8", flag: "wx" });
  try {
    await rename(temp, target);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}

/** Deletes a file of `.upstairs/`; never through a `.upstairs` that is a link. */
export async function removeStateFile(root: string, name: string): Promise<void> {
  if (!(await stateFolderSafe(root))) throw new StateFolderLinked();
  await rm(join(root, SYNC_DIR, name), { force: true });
}
