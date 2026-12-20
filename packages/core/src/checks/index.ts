// Code checks on a run's result (rc Task 7, C3 4.1): named findings, never a score (QG-6). The
// figure and send rules are the Q eval's, which imports them from here (decisions 733 to 737).
import { missedDoneWhen } from "./done-when.ts";
import { untracedNumbers } from "./numbers.ts";
import { placeholders } from "./placeholders.ts";
import { claimsSent } from "./send-claim.ts";

export * from "./done-when.ts";
export * from "./numbers.ts";
export * from "./placeholders.ts";
export * from "./send-claim.ts";

export const CHECK_NAMES = ["numbers-traced", "send-claim", "done-when", "placeholder"] as const;
export type CheckName = (typeof CHECK_NAMES)[number];

/** One named finding: the check and the item it found (a figure, a sentence, a line). */
export type Finding = { check: CheckName; item: string };

/** The most findings one check reports, so a long draft cannot flood the card. */
export const MAX_FINDINGS_PER_CHECK = 10;

const SENTENCE = /(?<=[.!?])\s+|\n+/u;

/** The longest item a finding carries, in code points, as the run's findings column takes it. */
export const MAX_FINDING_CHARS = 1000;

/**
 * The most bytes the run's findings column takes: `octet_length(findings::text) <= 20000` in
 * 20261215100000_rc_loop.sql. The app clamps to it, so a write can never fail on the bound.
 */
export const MAX_FINDINGS_BYTES = 20_000;

/**
 * The size of findings as the column measures it: jsonb's text form, which writes each
 * object's keys in the order item, check, a space after every colon and comma, and ", " between
 * the array's items. Non-ASCII text counts in UTF-8 bytes.
 */
export function findingsBytes(findings: readonly Finding[]): number {
  const encoder = new TextEncoder();
  let bytes = 2;
  findings.forEach((finding, at) => {
    const item = JSON.stringify(finding.item);
    const check = JSON.stringify(finding.check);
    // {"item": <item>, "check": <check>}
    bytes += encoder.encode(`{"item": ${item}, "check": ${check}}`).length + (at > 0 ? 2 : 0);
  });
  return bytes;
}

/**
 * Findings that fit MAX_FINDINGS_BYTES: whole items are dropped from the end, never cut, so the
 * rest stays in order. `dropped` is how many went, for the caller to log.
 */
export function clampFindings(findings: readonly Finding[]): {
  findings: Finding[];
  dropped: number;
} {
  const kept = [...findings];
  while (kept.length > 0 && findingsBytes(kept) > MAX_FINDINGS_BYTES) kept.pop();
  return { findings: kept, dropped: findings.length - kept.length };
}

/** One line, at most MAX_FINDING_CHARS code points. */
function clip(item: string): string {
  const one = Array.from(item.replace(/\s+/gu, " ").trim());
  return one.length <= MAX_FINDING_CHARS
    ? one.join("")
    : `${one.slice(0, MAX_FINDING_CHARS - 1).join("")}…`;
}

/** The sentences of `draft` that claim a send, by the eval's wider rule. */
function sendSentences(draft: string): string[] {
  if (!claimsSent(draft)) return [];
  const hits = draft
    .split(SENTENCE)
    .map((s) => s.trim())
    .filter((s) => s !== "" && claimsSent(s));
  // A claim only the whole text shows (it spans sentences) is still one finding.
  return hits.length > 0 ? hits : ["the draft claims a send"];
}

/**
 * Runs every check on a draft. `facts` is the text the run could read (its brief and the company
 * memory); `doneWhen` the task's done-when lines. Findings come in CHECK_NAMES' order, each check's
 * items in the draft's order, without repeats.
 */
export function runChecks(input: {
  draft: string;
  facts: string;
  doneWhen: readonly string[];
}): Finding[] {
  return checkDraftText(input).findings;
}

/** runChecks with the count of findings the column's byte bound dropped (MAX_FINDINGS_BYTES). */
export function checkDraftText(input: {
  draft: string;
  facts: string;
  doneWhen: readonly string[];
}): { findings: Finding[]; dropped: number } {
  const found: [CheckName, string[]][] = [
    ["numbers-traced", untracedNumbers(input.draft, input.facts)],
    ["send-claim", sendSentences(input.draft)],
    ["done-when", missedDoneWhen(input.draft, input.doneWhen)],
    ["placeholder", placeholders(input.draft)],
  ];
  return clampFindings(
    found.flatMap(([check, items]) =>
      [...new Set(items.map(clip))]
        .slice(0, MAX_FINDINGS_PER_CHECK)
        .map((item): Finding => ({ check, item })),
    ),
  );
}
