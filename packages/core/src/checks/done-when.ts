// The done-when check (rc Task 7, C3 2.1): of a task's done-when lines, code decides the ones that
// set a length in words or characters ("under 800 words", "at most 1,200 characters", "between
// 300 and 500 words", "500 words or fewer"). Every other line is for the run's own check against
// its brief (Standard's paragraph) and gives no finding here: code never guesses at a line it
// cannot read.

/** Words as the eval counts them: runs of non-space. */
export function countWords(text: string): number {
  return text
    .trim()
    .split(/\s+/u)
    .filter((w) => w.length > 0).length;
}

type Unit = "words" | "characters";
type Limit = { min: number | null; max: number | null; unit: Unit };

const N = String.raw`(\d{1,3}(?:,\d{3})+|\d+)`;
const UNIT = String.raw`(words?|characters?|chars?)`;
const num = (s: string): number => Number(s.replace(/,/gu, ""));
const unitOf = (s: string): Unit => (/^w/iu.test(s) ? "words" : "characters");

const BETWEEN = new RegExp(String.raw`\bbetween\s+${N}\s+and\s+${N}\s+${UNIT}\b`, "iu");
const RANGE = new RegExp(String.raw`\b${N}\s*(?:to|-|–)\s*${N}\s+${UNIT}\b`, "iu");
const MAX_BEFORE = new RegExp(
  String.raw`\b(?:under|below|fewer than|less than|at most|no more than|not more than|up to|max(?:imum)?|within)\s+${N}\s+${UNIT}\b`,
  "iu",
);
const MAX_AFTER = new RegExp(
  String.raw`\b${N}\s+${UNIT}\s+(?:or (?:fewer|less)|at most|max(?:imum)?)\b`,
  "iu",
);
const MIN_BEFORE = new RegExp(
  String.raw`\b(?:over|above|more than|at least|no fewer than|no less than|min(?:imum)?)\s+${N}\s+${UNIT}\b`,
  "iu",
);
const MIN_AFTER = new RegExp(
  String.raw`\b${N}\s+${UNIT}\s+(?:or more|at least|min(?:imum)?)\b`,
  "iu",
);

/** The length a done-when line sets, or null when it sets none code can read. */
export function lengthLimit(line: string): Limit | null {
  let m = BETWEEN.exec(line) ?? RANGE.exec(line);
  if (m !== null) {
    const a = num(m[1] as string);
    const b = num(m[2] as string);
    return { min: Math.min(a, b), max: Math.max(a, b), unit: unitOf(m[3] as string) };
  }
  m = MAX_BEFORE.exec(line) ?? MAX_AFTER.exec(line);
  if (m !== null) {
    const strict = /\b(?:under|below|fewer than|less than)\b/iu.test(m[0]);
    const n = num(m[1] as string);
    return { min: null, max: strict ? n - 1 : n, unit: unitOf(m[2] as string) };
  }
  m = MIN_BEFORE.exec(line) ?? MIN_AFTER.exec(line);
  if (m !== null) {
    const strict = /\b(?:over|above|more than)\b/iu.test(m[0]);
    const n = num(m[1] as string);
    return { min: strict ? n + 1 : n, max: null, unit: unitOf(m[2] as string) };
  }
  return null;
}

const DECIDE_HEADING = /^(#{1,6})[ \t]+for you to decide\b.*$/imu;

/**
 * The text a words limit counts. A flagship draft has two parts (the prompt's flagship
 * paragraph): "For you to decide", written to the founder, then the recommended route, which is
 * the text to send, and a length line is meant for that. When the draft has a heading "For you
 * to decide", this is the text after that section, which ends at the next heading of the same
 * or a higher level, without that heading's line. Otherwise, or when nothing follows the
 * section, it is the whole draft.
 */
export function wordsCounted(draft: string): string {
  const open = DECIDE_HEADING.exec(draft);
  if (open === null) return draft;
  const level = (open[1] as string).length;
  const rest = draft.slice(open.index + open[0].length);
  const next = new RegExp(String.raw`^#{1,${level}}[ \t]+\S.*$`, "mu").exec(rest);
  if (next === null) return draft;
  const after = rest.slice(next.index + next[0].length);
  return after.trim() === "" ? draft : after;
}

/**
 * The done-when lines the draft misses, each with what it found ("under 800 words: 900 words").
 * Characters count code points.
 */
export function missedDoneWhen(draft: string, doneWhen: readonly string[]): string[] {
  const missed: string[] = [];
  for (const line of doneWhen) {
    const limit = lengthLimit(line);
    if (limit === null) continue;
    const n =
      limit.unit === "words" ? countWords(wordsCounted(draft)) : Array.from(draft.trim()).length;
    if ((limit.min !== null && n < limit.min) || (limit.max !== null && n > limit.max))
      missed.push(`${line.replace(/\s+/gu, " ").trim()}: ${n} ${limit.unit}`);
  }
  return missed;
}
