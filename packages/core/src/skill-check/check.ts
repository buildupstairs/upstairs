import { createHash } from "node:crypto";
import { readSkillFrontmatter } from "./frontmatter.ts";
import {
  FILE_RULES,
  RULES,
  fileTooLarge,
  folderTooLarge,
  isMedia,
  ruleBinaryFile,
  ruleBroadTools,
  ruleHiddenPath,
  ruleInvalidFrontmatter,
  ruleNetworkAccess,
  ruleNoLicense,
  ruleRunsCode,
  skillMdTooLarge,
  viewOf,
  type Finding,
  type Hit,
  type RuleId,
  type SkillFile,
} from "./rules.ts";

/** The rules' version. A record checked under an older version is checked again. */
export const CHECK_VERSION = 1;

export type SkillCheck = {
  /** The frontmatter's `name`, or null when SKILL.md has none. */
  name: string | null;
  verdict: "pass" | "caution" | "refuse";
  findings: Finding[];
  /** SHA-256 hex over the sorted paths and their contents. */
  hash: string;
  version: number;
  /** How many files the check could not read: images, fonts and other media files (call 532). */
  unreadable: number;
};

const SKILL_MD = "SKILL.md";
/** The file of a finding about the whole folder. */
const FOLDER = ".";

const byPath = (a: SkillFile, b: SkillFile): number =>
  a.path < b.path ? -1 : a.path > b.path ? 1 : 0;

function hashOf(files: readonly SkillFile[]): string {
  const hash = createHash("sha256");
  for (const file of [...files].sort(byPath)) {
    const seen = [file.path, file.bytes, file.text];
    // A media file's head is what the check read of it (call 532).
    hash.update(JSON.stringify(file.head === undefined ? seen : [...seen, file.head]));
    hash.update("\n");
  }
  return hash.digest("hex");
}

function compare(a: Finding, b: Finding): number {
  if (a.level !== b.level) return a.level === "danger" ? -1 : 1;
  if (a.file !== b.file) return a.file < b.file ? -1 : 1;
  if (a.line !== b.line) {
    if (a.line === null) return -1;
    if (b.line === null) return 1;
    return a.line - b.line;
  }
  return a.rule < b.rule ? -1 : a.rule > b.rule ? 1 : 0;
}

/**
 * The hits of one file: its name, its text, then network_access where no danger rule caught the
 * line. A media file the reader found to be text all through is read like any other text.
 */
function fileHits(file: SkillFile): Hit[] {
  const hits = [...ruleHiddenPath(file), ...ruleBinaryFile(file), ...ruleRunsCode(file)];
  if (file.text === null) return hits;
  const view = viewOf(file.path, file.text);
  const text = FILE_RULES.flatMap((rule) => rule(view));
  const caught = new Set(
    text.filter((hit) => RULES[hit.rule].level === "danger").map((hit) => hit.line),
  );
  const network = ruleNetworkAccess(view).filter((hit) => !caught.has(hit.line));
  return [...hits, ...text, ...network];
}

/**
 * Judges a skill folder, given as its files, by text rules only. Pure apart
 * from hashing: it reads no file, makes no network or model call and runs
 * nothing. `folder` is the skill folder's base name.
 */
export function checkSkill(input: { folder: string; files: SkillFile[] }): SkillCheck {
  const { folder, files } = input;
  const found = new Map<string, Finding>();
  const add = (rule: RuleId, file: string, line: number | null): void => {
    const finding: Finding = { rule, level: RULES[rule].level, file, line };
    found.set(`${rule}\u0000${file}\u0000${line ?? ""}`, finding);
  };

  if (folderTooLarge(files)) add("too_large", FOLDER, null);

  const skillMd = files.find((file) => file.path === SKILL_MD);
  const front = skillMd && skillMd.text !== null ? readSkillFrontmatter(skillMd.text) : null;
  if (skillMd && skillMdTooLarge(skillMd)) add("too_large", SKILL_MD, null);
  if (ruleInvalidFrontmatter(front, folder)) add("invalid_skill", SKILL_MD, null);
  if (front) {
    if (ruleBroadTools(front)) add("broad_tools", SKILL_MD, null);
    if (ruleNoLicense(front)) add("no_license", SKILL_MD, null);
  }

  for (const file of files) {
    if (fileTooLarge(file)) add("too_large", file.path, null);
    for (const hit of fileHits(file)) add(hit.rule, file.path, hit.line);
  }
  // One caution for every media file the check could not read, together, at the first of them.
  // An empty one holds nothing; one that is text all through was read.
  const media = files
    .filter((file) => isMedia(file.path) && file.text === null && file.bytes > 0)
    .sort(byPath);
  const first = media[0];
  if (first !== undefined) add("unreadable_files", first.path, null);

  const findings = [...found.values()].sort(compare);
  const verdict = findings.some((f) => f.level === "danger")
    ? "refuse"
    : findings.length > 0
      ? "caution"
      : "pass";
  return {
    name: front?.name ?? null,
    verdict,
    findings,
    hash: hashOf(files),
    version: CHECK_VERSION,
    unreadable: media.length,
  };
}
