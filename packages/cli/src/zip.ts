// Reads the web interview's result: a zip of files for `upstairs/`. The zip
// comes from the network or from a file the founder names, so every name,
// size and byte is checked before anything is written. The zip directory is
// read here, and each entry is unpacked with node's zlib, which stops at the
// declared size: the work is bounded by the zip's length and the declared
// sizes, so neither a memory bomb nor a CPU bomb gets through.
import * as zlib from "node:zlib";
import {
  FOLDER,
  parseAgent,
  parseCompany,
  parseDesk,
  parseMemory,
  parseParked,
  parsePlan,
  type Issue,
  type Result,
} from "@upstairs/core";
import { copy } from "./copy.ts";
import { hasCode } from "./skills.ts";

/** At most this many bytes in one file of the bundle. */
export const MAX_ENTRY_BYTES = 1024 * 1024;
/** At most this many bytes of text in the whole bundle, and of zip read from disk or network. */
export const MAX_BUNDLE_BYTES = 5 * 1024 * 1024;
/** At most this many entries (files and folders) in the bundle. */
export const MAX_ENTRIES = 200;

/** The paths every bundle must hold, as entry names. */
export const REQUIRED = [`${FOLDER}/company.md`, `${FOLDER}/plan.md`];

const PREFIX = `${FOLDER}/`;
/** The folder entries a bundle may hold: `upstairs/` and the format's subfolders. */
const FOLDERS = new Set([PREFIX, `${PREFIX}agents/`, `${PREFIX}memory/`, `${PREFIX}proposal/`]);

type Parser = (text: string, path: string) => Result<unknown>;

// No decisions.md: the CLI cannot tell where a zip came from, and only the
// founder records a decision, with `team accept` (principle 4).
const TOP_FILES: Record<string, Parser> = {
  "company.md": parseCompany,
  "plan.md": parsePlan,
  "parked.md": parseParked,
  "desk.md": parseDesk,
};
const DECISIONS = `${FOLDER}/decisions.md`;

/**
 * The core parser for a path inside `upstairs/`, or `undefined` for a path
 * the format does not have. Proposals are agent files (spec 6.2).
 */
function parserFor(rel: string): Parser | undefined {
  if (Object.hasOwn(TOP_FILES, rel)) return TOP_FILES[rel];
  const [dir, name, ...rest] = rel.split("/");
  if (rest.length > 0 || name === undefined) return undefined;
  if (dir === "agents" || dir === "proposal") return parseAgent;
  if (dir === "memory") return parseMemory;
  return undefined;
}

// C0 and C1 controls, DEL, zero-width and bidi controls, line and paragraph
// separators and the BOM: characters that could move the cursor, recolour the
// terminal or make a printed name look like another one.
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/gu;

/** `text` with every control or invisible character as `\u{hex}`, safe to print. */
export function printable(text: string): string {
  return text.replace(HIDDEN, (ch) => `\\u{${(ch.codePointAt(0) ?? 0).toString(16)}}`);
}

/** Why an entry name is refused, or `undefined` for a name the bundle may hold. */
function nameProblem(name: string): string | undefined {
  const b = copy.bundle;
  // `:` also catches a drive letter (C:/) and an NTFS stream (a.md:x).
  if (name.includes("\0") || name.includes(":")) return b.badCharacter;
  if (name.includes("\\")) return b.backslash;
  if (name.startsWith("/")) return b.absolute;
  const isFolder = name.endsWith("/");
  const parts = (isFolder ? name.slice(0, -1) : name).split("/");
  if (parts.some((p) => p === "" || p === "." || p === "..")) return b.dotSegment;
  if (!name.startsWith(PREFIX)) return b.outside;
  if (isFolder) return FOLDERS.has(name) ? undefined : b.unknownFolder;
  if (name.toLowerCase() === DECISIONS) return b.decisions;
  if (!name.endsWith(".md")) return b.notMarkdown;
  return parserFor(name.slice(PREFIX.length)) === undefined ? b.unknownFile : undefined;
}

/**
 * An entry macOS adds when it compresses a folder: anything under the
 * top-level `__MACOSX/`, and a file named `.DS_Store` in any folder. readBundle
 * skips them before the name checks.
 */
function isMacExtra(name: string): boolean {
  return name.startsWith("__MACOSX/") || name.split("/").at(-1) === ".DS_Store";
}

/**
 * The name two entries share when they would land on one file: the same name
 * on a case-insensitive file system, and an agent in `agents/` and in
 * `proposal/` (init --from writes both to `proposal/`).
 */
function sameFileKey(name: string): string {
  return name
    .normalize("NFC")
    .toLowerCase()
    .replace(/^upstairs\/agents\//, "upstairs/proposal/");
}

const SIG_END = 0x06054b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_LOCAL = 0x04034b50;
const END_BYTES = 22;
const CENTRAL_BYTES = 46;
const LOCAL_BYTES = 30;
const FLAG_ENCRYPTED = 0x1;
const FLAG_UTF8 = 0x800;
const STORED = 0;
const DEFLATED = 8;

/** One entry from the central directory, with where its data lies. */
type Entry = {
  name: string;
  flags: number;
  method: number;
  crc: number;
  compressedSize: number;
  size: number;
  /** The local header's offset and the end of the entry's data. */
  start: number;
  dataStart: number;
  end: number;
};

class NotAZip extends Error {}

const UTF8_NAMES = new TextDecoder("utf-8");
const LATIN1_NAMES = new TextDecoder("latin1");

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

/**
 * Reads the zip's central directory without unpacking anything. Refuses (as
 * `notAZip`) a zip without a well-formed end record, a multi-disk or zip64
 * zip, a directory or an entry that lies outside the bytes, and a local
 * header whose name differs from its directory entry. Refuses more than 200
 * entries from the count alone, and entries that share or overlap their data
 * (a bomb that points every entry at one stream), before any entry is read.
 */
function readDirectory(bytes: Uint8Array): Entry[] | string {
  const b = copy.bundle;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (at: number): number => view.getUint16(at, true);
  const u32 = (at: number): number => view.getUint32(at, true);
  try {
    let endAt = -1;
    const lowest = Math.max(0, bytes.length - END_BYTES - 0xffff);
    for (let at = bytes.length - END_BYTES; at >= lowest; at--) {
      if (u32(at) === SIG_END && at + END_BYTES + u16(at + 20) === bytes.length) {
        endAt = at;
        break;
      }
    }
    if (endAt < 0) throw new NotAZip();
    const count = u16(endAt + 10);
    const dirSize = u32(endAt + 12);
    const dirStart = u32(endAt + 16);
    // Disk numbers must be 0 and both counts equal; 0xffff and 0xffffffff mark zip64.
    if (u16(endAt + 4) !== 0 || u16(endAt + 6) !== 0 || u16(endAt + 8) !== count) {
      throw new NotAZip();
    }
    if (count === 0xffff || dirSize === 0xffffffff || dirStart === 0xffffffff) throw new NotAZip();
    if (count > MAX_ENTRIES) return b.tooManyEntries;
    const dirEnd = dirStart + dirSize;
    if (dirEnd > endAt) throw new NotAZip();

    const entries: Entry[] = [];
    let at = dirStart;
    for (let i = 0; i < count; i++) {
      if (at + CENTRAL_BYTES > dirEnd || u32(at) !== SIG_CENTRAL) throw new NotAZip();
      const flags = u16(at + 8);
      const nameLength = u16(at + 28);
      const next = at + CENTRAL_BYTES + nameLength + u16(at + 30) + u16(at + 32);
      if (next > dirEnd) throw new NotAZip();
      const nameBytes = bytes.subarray(at + CENTRAL_BYTES, at + CENTRAL_BYTES + nameLength);
      const start = u32(at + 42);
      const compressedSize = u32(at + 20);
      if (start + LOCAL_BYTES > dirStart || u32(start) !== SIG_LOCAL) throw new NotAZip();
      const localName = u16(start + 26);
      const dataStart = start + LOCAL_BYTES + localName + u16(start + 28);
      const end = dataStart + compressedSize;
      if (end > dirStart) throw new NotAZip();
      const local = bytes.subarray(start + LOCAL_BYTES, start + LOCAL_BYTES + localName);
      if (!sameBytes(local, nameBytes)) throw new NotAZip();
      entries.push({
        name: ((flags & FLAG_UTF8) !== 0 ? UTF8_NAMES : LATIN1_NAMES).decode(nameBytes),
        flags,
        method: u16(at + 10),
        crc: u32(at + 16),
        compressedSize,
        size: u32(at + 24),
        start,
        dataStart,
        end,
      });
      at = next;
    }

    const compressed = entries.reduce((sum, e) => sum + e.compressedSize, 0);
    if (compressed > bytes.length) return b.overlap;
    const byStart = [...entries].sort((x, y) => x.start - y.start);
    for (let i = 1; i < byStart.length; i++) {
      const before = byStart[i - 1];
      const entry = byStart[i];
      if (before !== undefined && entry !== undefined && entry.start < before.end) return b.overlap;
    }
    return entries;
  } catch (error) {
    // DataView throws a RangeError for a read past the end.
    if (error instanceof NotAZip || error instanceof RangeError) return b.notAZip;
    throw error;
  }
}

/**
 * True when this Node can check a zip entry's checksum: zlib.crc32 is in
 * Node 20.15 to 20.x and 22.2 and later (`engines` is `^20.15.0 || >=22.2.0`).
 */
export function canCheckZips(): boolean {
  return typeof zlib.crc32 === "function";
}

function crc32(data: Uint8Array): number {
  if (!canCheckZips()) throw new Error(copy.bundle.noCrc32);
  return zlib.crc32(data);
}

/**
 * Unpacks one entry into at most its declared size: a stored entry is copied,
 * a deflated one goes through `inflateRawSync` with `maxOutputLength`, which
 * stops as soon as the output passes the declared size. Returns the bytes or
 * the issue message.
 */
function unpack(bytes: Uint8Array, entry: Entry): Uint8Array | string {
  const b = copy.bundle;
  const raw = bytes.subarray(entry.dataStart, entry.end);
  let data: Uint8Array;
  if (entry.method === STORED) {
    data = raw;
  } else {
    try {
      data = zlib.inflateRawSync(raw, { maxOutputLength: Math.max(1, entry.size) });
    } catch (error) {
      return hasCode(error, "ERR_BUFFER_TOO_LARGE") ? b.sizeMismatch : b.badEntry;
    }
  }
  if (data.length !== entry.size) return b.sizeMismatch;
  if (crc32(data) >>> 0 !== entry.crc) return b.badCrc;
  return data;
}

const DECODER = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/**
 * Unzips the interview result and checks it. Every entry name must be a
 * plain path in `upstairs/` (no `..` or `.` part, no backslash, no absolute
 * path, no `:` or NUL) that the format has, each file at most 1 MB, all files
 * at most 5 MB together, at most 200 entries, no name twice (also when only
 * the case differs, or for one agent in `agents/` and `proposal/`), stored or
 * deflated and not encrypted, and `company.md` and `plan.md` must be there.
 * `decisions.md` is refused: a bundle carries no founder decision. The
 * entries macOS adds (`__MACOSX/` and `.DS_Store`) are skipped without an
 * issue; they count toward the entry and size limits but are never unpacked.
 * Names, sizes and where each entry's data lies are checked from the zip's
 * directory before a byte is unpacked; then each entry is unpacked to at most
 * its declared size, and its real size and checksum must match.
 *
 * Each file must be UTF-8 (a BOM stays) and pass its core parser by path.
 * Returns the text of every file by its entry name, such as
 * `upstairs/plan.md`. Issues use the entry name as `path`, with control
 * characters escaped; an issue about the whole zip has the path `""`.
 */
export function readBundle(bytes: Uint8Array): Result<Record<string, string>> {
  const b = copy.bundle;
  if (!canCheckZips()) throw new Error(b.noCrc32);
  const directory = readDirectory(bytes);
  if (typeof directory === "string")
    return { ok: false, issues: [{ path: "", message: directory }] };

  const issues: Issue[] = [];
  const seen = new Set<string>();
  const accepted: Entry[] = [];
  let total = 0;
  for (const entry of directory) {
    const path = printable(entry.name);
    if (isMacExtra(entry.name)) {
      // Never unpacked or written, but its declared size counts, so the
      // limits hold for the zip as it is.
      if (entry.size > MAX_ENTRY_BYTES) issues.push({ path, message: b.entryTooLarge });
      else total += entry.size;
      continue;
    }
    const problem = nameProblem(entry.name);
    if (problem !== undefined) {
      issues.push({ path, message: problem });
      continue;
    }
    const key = sameFileKey(entry.name);
    if (seen.has(key)) {
      issues.push({ path, message: b.twice });
      continue;
    }
    seen.add(key);
    if (entry.name.endsWith("/")) continue;
    if ((entry.flags & FLAG_ENCRYPTED) !== 0) {
      issues.push({ path, message: b.encrypted });
    } else if (entry.method !== STORED && entry.method !== DEFLATED) {
      issues.push({ path, message: b.badMethod });
    } else if (entry.size > MAX_ENTRY_BYTES) {
      issues.push({ path, message: b.entryTooLarge });
    } else {
      total += entry.size;
      accepted.push(entry);
    }
  }
  if (total > MAX_BUNDLE_BYTES) issues.push({ path: "", message: b.tooLarge });
  for (const name of REQUIRED) {
    if (!seen.has(name)) issues.push({ path: name, message: b.missing });
  }
  if (issues.length > 0) return { ok: false, issues };

  const files: Record<string, string> = {};
  for (const entry of accepted) {
    const path = printable(entry.name);
    const data = unpack(bytes, entry);
    if (typeof data === "string") {
      issues.push({ path, message: data });
      continue;
    }
    let text: string;
    try {
      text = DECODER.decode(data);
    } catch {
      issues.push({ path, message: b.notUtf8 });
      continue;
    }
    const parse = parserFor(entry.name.slice(PREFIX.length));
    if (parse === undefined) throw new Error(`${path} has no parser`);
    const parsed = parse(text, path);
    if (!parsed.ok) {
      issues.push(...parsed.issues);
      continue;
    }
    files[entry.name] = text;
  }
  return issues.length > 0 ? { ok: false, issues } : { ok: true, value: files };
}
