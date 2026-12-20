import { createHash } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { lstat, open, opendir, type FileHandle } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { LIMITS, MEDIA_HEAD, isMedia, type SkillFile } from "@upstairs/core";
import { hasCode } from "./skills.ts";

// The reader of `upstairs skills check` and `upstairs skills import` (plan P9). It walks a skill
// folder the founder names without following a link, stops as soon as the folder passes the
// check's limits, and reads each regular text file once. A media file (an image, a font, a
// document, a sound or a video) it reads until its bytes stop being text, which for a real one is
// within its first bytes; one that is text all through is read as text (call 532). It
// reads no file outside the folder, runs nothing and makes no network call.

export type FolderProblem = "not_a_folder" | "no_skill_md" | "symlink" | "too_large" | "unreadable";

/**
 * The limit a folder passed (`LIMITS` in core): files, folders, bytes in all, bytes of text, or
 * bytes of one text file.
 */
export type SizeLimit = "files" | "folders" | "totalBytes" | "textBytes" | "fileBytes";

/**
 * A skill folder as its files, or why it cannot be checked. `path` is the problem's place
 * relative to the folder with `/`, or null when the problem is the folder itself. A folder too
 * large names the limit it passed, and for `fileBytes` the file's size in `bytes`.
 */
export type FolderRead =
  | { ok: true; name: string; files: SkillFile[] }
  | { ok: false; problem: Exclude<FolderProblem, "too_large">; path: string | null }
  | {
      ok: false;
      problem: "too_large";
      path: string | null;
      limit: SizeLimit;
      bytes: number | null;
    };

/** The failure of a read, for a caller that throws it (the import's copy of a media file). */
export type FolderFailure = Extract<FolderRead, { ok: false }>;

/** Entries the reader leaves out, at any depth: they belong to the tools, not to the skill. */
const SKIPPED = new Set([".git", "node_modules", ".DS_Store"]);

/** A folder of a skill holds at most this many folders, so a tree of empty folders stops early. */
const MAX_FOLDERS = LIMITS.files;

/**
 * Opens without following a link, and without waiting on a named pipe that took a file's place
 * after the walk. Windows has neither flag, and the walk's lstat stays the check there.
 */
const OPEN_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

/**
 * Ends a read with a problem; readSkillFolder turns it into its result, and the import's copy of
 * a media file throws it.
 */
export class Stop extends Error {
  readonly failure: FolderFailure;
  constructor(failure: FolderFailure) {
    super(failure.problem);
    this.failure = failure;
  }
}

/** A stop with `problem` at `path`. */
const fail = (problem: Exclude<FolderProblem, "too_large">, path: string | null): Stop =>
  new Stop({ ok: false, problem, path });

/** The folder passed `limit`; `path` and `bytes` name the file for `fileBytes`. */
const tooLarge = (
  limit: SizeLimit,
  path: string | null = null,
  bytes: number | null = null,
): Stop => new Stop({ ok: false, problem: "too_large", path, limit, bytes });

const UNREADABLE = ["EACCES", "EPERM", "EIO", "EBUSY"];

/**
 * A failure of the file system at `path` as the reader reports it. An entry that went away
 * during the walk (ENOENT, ENOTDIR) is `unreadable` too: the folder changed under the check.
 */
function stopFor(error: unknown, path: string | null): Stop {
  if (error instanceof Stop) return error;
  // ELOOP: O_NOFOLLOW met a link that took a file's place after the walk.
  if (hasCode(error, "ELOOP")) return fail("symlink", path);
  if (hasCode(error, ...UNREADABLE, "ENOENT", "ENOTDIR")) return fail("unreadable", path);
  throw error;
}

type Found = { path: string; bytes: number };

/**
 * Walks `root` depth first and gives its regular files with their sizes, unsorted. Stops with
 * `symlink` at the first link, `unreadable` at an entry that is neither a file nor a folder (a
 * pipe, a socket, a device) or a folder it cannot list, and `too_large` as soon as it passes
 * the file, folder, byte, text or one-file limit, before it lists further. Media files count
 * toward the files and the bytes in all, not toward the text.
 */
async function walk(root: string, skipTop: ReadonlySet<string>): Promise<Found[]> {
  const found: Found[] = [];
  let total = 0;
  let text = 0;
  let folders = 0;
  const visit = async (rel: string): Promise<void> => {
    const place = rel === "" ? null : rel;
    let dir;
    try {
      dir = await opendir(rel === "" ? root : join(root, rel));
    } catch (error) {
      throw stopFor(error, place);
    }
    try {
      // `for await` closes the folder when the loop ends or throws. opendir streams the names,
      // so a folder of a million entries stops at the limit instead of being listed whole.
      for await (const entry of dir) {
        if (SKIPPED.has(entry.name) || (rel === "" && skipTop.has(entry.name))) continue;
        const path = rel === "" ? entry.name : `${rel}/${entry.name}`;
        // The entry's own lstat, not the listing's type, which some file systems leave unknown.
        let info: Stats;
        try {
          info = await lstat(join(root, path));
        } catch (error) {
          throw stopFor(error, path);
        }
        if (info.isSymbolicLink()) throw fail("symlink", path);
        if (info.isDirectory()) {
          folders += 1;
          if (folders > MAX_FOLDERS) throw tooLarge("folders");
          await visit(path);
          continue;
        }
        if (!info.isFile()) throw fail("unreadable", path);
        total += info.size;
        found.push({ path, bytes: info.size });
        if (found.length > LIMITS.files) throw tooLarge("files");
        if (total > LIMITS.totalBytes) throw tooLarge("totalBytes");
        if (isMedia(path)) continue;
        if (info.size > LIMITS.fileBytes) throw tooLarge("fileBytes", path, info.size);
        text += info.size;
        if (text > LIMITS.textBytes) throw tooLarge("textBytes");
      }
    } catch (error) {
      throw stopFor(error, place);
    }
  };
  await visit("");
  return found;
}

const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** The file's text, or null when it is not UTF-8. A leading BOM stays, as the check expects. */
function decode(bytes: Uint8Array): string | null {
  try {
    return decoder.decode(bytes);
  } catch {
    return null;
  }
}

/**
 * Reads one text file, at most `budget` bytes of it, the text the check has left or the limit of
 * one file, whichever is less: a file that grew past it since the walk stops with `too_large`, a
 * link or a non-file that took its place with `symlink` or `unreadable`.
 */
async function readOne(root: string, path: string, budget: number): Promise<SkillFile> {
  let handle;
  try {
    handle = await open(join(root, path), OPEN_FLAGS);
  } catch (error) {
    throw stopFor(error, path);
  }
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw fail("unreadable", path);
    // One byte more than the budget shows a file that grew past it.
    const buffer = Buffer.alloc(Math.min(info.size, budget) + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    if (length > budget) {
      throw info.size > LIMITS.fileBytes
        ? tooLarge("fileBytes", path, info.size)
        : tooLarge("textBytes");
    }
    // A file that grew or shrank while it was read is not the file the check would judge.
    if (length !== info.size) throw fail("unreadable", path);
    const bytes = buffer.subarray(0, length);
    return { path, text: decode(bytes), bytes: length };
  } catch (error) {
    throw stopFor(error, path);
  } finally {
    await handle.close();
  }
}

/** Ends text: NUL and every control byte but tab, line feed and carriage return. */
const isControl = (byte: number): boolean =>
  byte < 0x20 && byte !== 9 && byte !== 10 && byte !== 13;

/**
 * Reads bytes in order and tells whether they are still text: valid UTF-8 without a control byte
 * other than tab, line feed and carriage return. Linear in the bytes it is given.
 */
class TextScan {
  private readonly decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  private readonly parts: string[] = [];
  text = true;

  /** Takes the next bytes; `keep` keeps their text for `end`. */
  push(chunk: Uint8Array, keep: boolean): void {
    if (!this.text) return;
    for (const byte of chunk) {
      if (isControl(byte)) {
        this.text = false;
        return;
      }
    }
    try {
      const part = this.decoder.decode(chunk, { stream: true });
      if (keep) this.parts.push(part);
    } catch {
      this.text = false;
    }
  }

  /** The text of every byte, or null when they are not text. */
  end(keep: boolean): string | null {
    if (!this.text) return null;
    try {
      const last = this.decoder.decode();
      if (keep) this.parts.push(last);
    } catch {
      this.text = false;
      return null;
    }
    return this.parts.join("");
  }
}

/** The first read of a media file: enough for a real binary to stop being text. */
const FIRST_READ = 512;
/** Each later read of a media file that is still text. */
const TEXT_READ = 1 << 16;

/**
 * Reads the media file `path` until its bytes stop being text (call 532): a real image or font
 * stops within its first bytes, and is given with text null, its size and its first `MEDIA_HEAD`
 * bytes as hex. A file that is text all through is given as text; it counts as text only then,
 * so one larger than the limit of a text file stops with `too_large` (`fileBytes`), and one past
 * the text `budget` with `too_large` (`textBytes`). Its text is kept up to the limit of a text
 * file only; past it the bytes are scanned, never kept, so a binary with a long ASCII head (a
 * PDF) is media. A link or a non-file that took its place stops with `symlink` or `unreadable`.
 */
async function readMedia(root: string, path: string, budget: number): Promise<SkillFile> {
  let handle;
  try {
    handle = await open(join(root, path), OPEN_FLAGS);
  } catch (error) {
    throw stopFor(error, path);
  }
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw fail("unreadable", path);
    const scan = new TextScan();
    let head = "";
    let length = 0;
    for (;;) {
      const size = length === 0 ? FIRST_READ : TEXT_READ;
      const buffer = Buffer.alloc(size);
      const { bytesRead } = await handle.read(buffer, 0, size, length);
      if (bytesRead === 0) break;
      const chunk = buffer.subarray(0, bytesRead);
      if (length === 0) head = chunk.subarray(0, MEDIA_HEAD).toString("hex");
      length += bytesRead;
      scan.push(chunk, length <= LIMITS.fileBytes);
      if (!scan.text) return { path, text: null, bytes: info.size, head };
    }
    const text = scan.end(length <= LIMITS.fileBytes);
    if (text === null) return { path, text: null, bytes: info.size, head };
    if (length > LIMITS.fileBytes) throw tooLarge("fileBytes", path, length);
    if (length > budget) throw tooLarge("textBytes");
    // A file that grew or shrank while it was read is not the file the check would judge.
    if (length !== info.size) throw fail("unreadable", path);
    return { path, text, bytes: length, head };
  } catch (error) {
    throw stopFor(error, path);
  } finally {
    await handle.close();
  }
}

const byPath = (a: Found, b: Found): number => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

/** What is at `path`, without following a link, or null when nothing is there. */
async function lstatOrStop(path: string, rel: string | null): Promise<Stats | null> {
  try {
    return await lstat(path);
  } catch (error) {
    if (hasCode(error, "ENOENT", "ENOTDIR")) return null;
    if (hasCode(error, ...UNREADABLE)) throw fail("unreadable", rel);
    throw error;
  }
}

/** The folder, then its SKILL.md: a real folder with a regular file SKILL.md at its top. */
async function checkShape(root: string): Promise<void> {
  const folder = await lstatOrStop(root, null);
  if (folder === null) throw fail("not_a_folder", null);
  if (folder.isSymbolicLink()) throw fail("symlink", null);
  if (!folder.isDirectory()) throw fail("not_a_folder", null);
  const skillMd = await lstatOrStop(join(root, "SKILL.md"), "SKILL.md");
  if (skillMd === null || skillMd.isDirectory()) throw fail("no_skill_md", null);
  if (skillMd.isSymbolicLink()) throw fail("symlink", "SKILL.md");
  if (!skillMd.isFile()) throw fail("unreadable", "SKILL.md");
}

/**
 * Reads the skill folder `folder` (resolved against the process's folder when relative) for the
 * check: its regular files, sorted by path, each with its text (null when it is not UTF-8) and
 * its size in bytes, and the folder's base name. Each path appears once. `.git/`,
 * `node_modules/` and `.DS_Store` are left out at any depth, and the names in `skip` at the
 * folder's top (doctor's re-read leaves out the import record). A link anywhere, the folder
 * itself included, refuses the folder before any file is read.
 */
export async function readSkillFolder(
  folder: string,
  options: { skip?: readonly string[] } = {},
): Promise<FolderRead> {
  const root = resolve(folder);
  try {
    await checkShape(root);
    const found = (await walk(root, new Set(options.skip))).sort(byPath);
    const files: SkillFile[] = [];
    let left = LIMITS.textBytes;
    for (const { path } of found) {
      // A media file: read until it stops being text, so a binary costs a few bytes and a file
      // that is text all through is read as text and counts as text (call 532).
      if (isMedia(path)) {
        const file = await readMedia(root, path, left);
        if (file.text !== null) left -= file.bytes;
        files.push(file);
        continue;
      }
      const file = await readOne(root, path, Math.min(left, LIMITS.fileBytes));
      left -= file.bytes;
      files.push(file);
    }
    return { ok: true, name: basename(root), files };
  } catch (error) {
    if (error instanceof Stop) return error.failure;
    throw error;
  }
}

/** A media file as the import record keeps it: its path, its size and the SHA-256 of its bytes. */
export type MediaDigest = { path: string; bytes: number; sha256: string };

/** How much of a media file one read takes. */
const CHUNK = 1 << 20;

/** A failure of the copy's own file, which is the import's to report, not the reader's. */
class DestFailure {
  readonly cause: unknown;
  constructor(cause: unknown) {
    this.cause = cause;
  }
}

/** Runs `step` on the copy's own file, so its failure is told apart from the source's. */
async function onDest<T>(step: () => Promise<T>): Promise<T> {
  try {
    return await step();
  } catch (error) {
    throw new DestFailure(error);
  }
}

/** Writes all of `chunk` to `out`, however many writes it takes. */
async function writeAll(out: FileHandle, chunk: Buffer): Promise<void> {
  let done = 0;
  while (done < chunk.length) {
    const { bytesWritten } = await out.write(chunk, done, chunk.length - done);
    done += bytesWritten;
  }
}

/**
 * Reads the media file `path` of the folder `root` once, without following a link, and gives
 * the SHA-256 of its bytes; with `dest`, writes the same bytes to the new file `dest` on the way.
 * The file must still be a regular file of `bytes` bytes, the size the check saw; with `sha256`,
 * its bytes must hash to it. Anything else throws `Stop`: `symlink` for a link that took its
 * place, `unreadable` for a file that changed, went away or cannot be read. A failure to write
 * `dest` throws as it is.
 */
async function streamMedia(
  root: string,
  path: string,
  bytes: number,
  options: { dest?: string; sha256?: string; head?: string } = {},
): Promise<string> {
  let handle;
  try {
    handle = await open(join(root, path), OPEN_FLAGS);
  } catch (error) {
    throw stopFor(error, path);
  }
  let out: FileHandle | undefined;
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size !== bytes) throw fail("unreadable", path);
    const dest = options.dest;
    if (dest !== undefined) out = await onDest(() => open(dest, "wx"));
    const hash = createHash("sha256");
    const scan = new TextScan();
    const buffer = Buffer.alloc(Math.min(CHUNK, bytes + 1));
    let length = 0;
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, length);
      if (bytesRead === 0) break;
      // The head the check judged must still be the file's head.
      if (length === 0 && options.head !== undefined) {
        const head = buffer.subarray(0, Math.min(bytesRead, MEDIA_HEAD)).toString("hex");
        if (head !== options.head) throw fail("unreadable", path);
      }
      scan.push(buffer.subarray(0, bytesRead), false);
      length += bytesRead;
      // A file that grew while it was read is not the file the check saw.
      if (length > bytes) throw fail("unreadable", path);
      const chunk = buffer.subarray(0, bytesRead);
      hash.update(chunk);
      const target = out;
      if (target !== undefined) await onDest(() => writeAll(target, chunk));
    }
    const digest = hash.digest("hex");
    if (length !== bytes) throw fail("unreadable", path);
    // A file the check saw stop being text that is now text all through is another file.
    if (scan.end(false) !== null) throw fail("unreadable", path);
    if (options.sha256 !== undefined && digest !== options.sha256) throw fail("unreadable", path);
    const target = out;
    out = undefined;
    if (target !== undefined) await onDest(() => target.close());
    return digest;
  } catch (error) {
    if (error instanceof DestFailure) throw error.cause;
    throw stopFor(error, path);
  } finally {
    await out?.close().catch(() => undefined);
    await handle.close();
  }
}

/**
 * The size and SHA-256 of each media file among `files` (the reader's result for `root`), sorted
 * by path. Throws `Stop` when one of them changed since the read.
 */
export async function digestMedia(
  root: string,
  files: readonly SkillFile[],
): Promise<MediaDigest[]> {
  const media: MediaDigest[] = [];
  for (const file of files) {
    // A media file read as text is copied from its text, as any text file.
    if (!isMedia(file.path) || file.text !== null) continue;
    const sha256 = await streamMedia(root, file.path, file.bytes, { head: file.head ?? "" });
    media.push({ path: file.path, bytes: file.bytes, sha256 });
  }
  return media.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/**
 * Copies the media file `digest.path` of the folder `root` to the new file `dest`, byte for byte.
 * Throws `Stop` when the file is no longer the one `digest` names; `dest` may then hold part of
 * it, and the caller deletes it.
 */
export async function copyMedia(root: string, digest: MediaDigest, dest: string): Promise<void> {
  await streamMedia(root, digest.path, digest.bytes, { dest, sha256: digest.sha256 });
}
