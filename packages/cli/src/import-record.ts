import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { isSlug, LIMITS, RULES, type Finding, type RuleId } from "@upstairs/core";
import { z } from "zod";
import type { MediaDigest } from "./skill-folder.ts";
import { hasCode, kindOf } from "./skills.ts";

// The record `upstairs skills import` writes into each skill folder it imports (plan P9): what
// was checked, when, under which version of the rules, and whether the founder accepted its
// cautions. `upstairs doctor` reads it to tell when the skill changed since its check, and the
// import reads it to tell an earlier import of the same skill from someone else's folder.

/** The record's file name, at the top of an imported skill folder. */
export const IMPORT_RECORD = ".upstairs-import.json";

export type ImportRecord = {
  skill: string;
  /** The source folder's base name only, never a full path. */
  source: string;
  checkedAt: string;
  checkVersion: number;
  hash: string;
  verdict: "pass" | "caution";
  findings: Finding[];
  accepted: boolean;
  /**
   * The skill's media files (call 532), which the check does not read: each one's size and the
   * SHA-256 of the bytes the import copied, so doctor tells when one changed. A record written
   * before call 532 has none.
   */
  media: MediaDigest[];
};

const RULE_IDS = Object.keys(RULES) as [RuleId, ...RuleId[]];

const FindingSchema = z
  .object({
    rule: z.enum(RULE_IDS),
    level: z.literal("caution"),
    file: z.string().min(1).max(4096),
    line: z.number().int().positive().nullable(),
  })
  .strict()
  .refine((f) => RULES[f.rule].level === f.level, "the rule's level differs");

const MediaSchema = z
  .object({
    path: z.string().min(1).max(4096),
    bytes: z.number().int().nonnegative(),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict();

const RecordSchema = z
  .object({
    skill: z.string().max(64).refine(isSlug, "must be a skill name"),
    source: z
      .string()
      .min(1)
      .max(255)
      .refine((s) => !/[/\\\0\n\r]/.test(s) && s !== "." && s !== "..", "must be a base name"),
    checkedAt: z.iso.datetime(),
    checkVersion: z.number().int().nonnegative(),
    hash: z.string().regex(/^[0-9a-f]{64}$/),
    verdict: z.enum(["pass", "caution"]),
    findings: z.array(FindingSchema).max(10_000),
    accepted: z.boolean(),
    media: z.array(MediaSchema).max(LIMITS.files).default([]),
  })
  .strict()
  // A pass has no finding and nothing to accept; a caution is imported only once accepted.
  .refine(
    (r) => (r.verdict === "pass") === (r.findings.length === 0),
    "verdict and findings differ",
  )
  .refine((r) => r.accepted === (r.verdict === "caution"), "accepted and verdict differ");

/** The record in `text`, or `undefined` for anything that is not a record. */
export function parseImportRecord(text: string): ImportRecord | undefined {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return undefined;
  }
  const parsed = RecordSchema.safeParse(data);
  return parsed.success ? parsed.data : undefined;
}

/** The record's text, checked to read back the same. */
export function renderImportRecord(record: ImportRecord): string {
  return `${JSON.stringify(RecordSchema.parse(record), null, 2)}\n`;
}

/**
 * The record in the skill folder `folder`, read without following a link: `undefined` when the
 * folder has none, `"unreadable"` when the record is a link, a folder, a file upstairs cannot
 * read or a file that does not parse.
 */
export async function readImportRecord(
  folder: string,
): Promise<ImportRecord | "unreadable" | undefined> {
  const path = join(folder, IMPORT_RECORD);
  const kind = await kindOf(path);
  if (kind === "absent") return undefined;
  if (kind !== "file") return "unreadable";
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (hasCode(error, "EACCES", "EPERM", "EIO", "ENOENT", "EISDIR")) return "unreadable";
    throw error;
  }
  return parseImportRecord(text) ?? "unreadable";
}
