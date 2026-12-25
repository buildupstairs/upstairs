// Deterministic text helpers for the MCP tools: no model anywhere. Ported from the web app's
// first MCP text helpers (V1), plus the cleaning of text a tool writes.

/**
 * Two texts that differ only in case, spacing or punctuation count as the
 * same item: "Price: €39!" becomes "price €39".
 */
export function normaliseText(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFKC")
    .replace(/[^\p{L}\p{N}€$£%]+/gu, " ")
    .trim();
}

const STOP_WORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "about",
  "any",
  "can",
  "did",
  "do",
  "does",
  "for",
  "from",
  "have",
  "how",
  "in",
  "is",
  "it",
  "of",
  "on",
  "or",
  "our",
  "the",
  "their",
  "to",
  "we",
  "what",
  "which",
  "with",
  "you",
  "your",
]);

/** The words of a text that carry meaning: normalised, without stop words and one-letter words. */
export function words(text: string): string[] {
  return normaliseText(text)
    .replace(/[._-]+/g, " ")
    .split(" ")
    .filter((word) => word.length > 1 && !STOP_WORDS.has(word));
}

/** "price" finds "pricing", "customer" finds "customers": equal, or the same first four letters. */
function sameWord(one: string, other: string): boolean {
  if (one === other) return true;
  return one.length >= 4 && other.length >= 4 && one.slice(0, 4) === other.slice(0, 4);
}

export type Searchable = { kind: string; topic: string; text: string };

/**
 * How well an item answers a query. Each word of the query counts once: 3 for
 * a hit on the kind, 2 on the topic, 1 in the text. 0 means no match.
 */
export function matchScore(query: string, item: Searchable): number {
  const kindWords = words(item.kind);
  const topicWords = words(item.topic);
  const textWords = words(item.text);
  const hits = (candidates: string[], word: string): boolean =>
    candidates.some((candidate) => sameWord(word, candidate));

  let score = 0;
  for (const word of words(query)) {
    if (hits(kindWords, word)) score += 3;
    else if (hits(topicWords, word)) score += 2;
    else if (hits(textWords, word)) score += 1;
  }
  return score;
}

// Control characters have no place in a file: an escape sequence can recolour
// or rewrite the founder's terminal when a command prints the file. Both sets
// hold C0, DEL and C1.
/** All but tab and newline. */
const BLOCK_CONTROLS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;
/** All but tab, newline, vertical tab, form feed and CR, which count as whitespace in a line. */
const LINE_CONTROLS = /[\u0000-\u0008\u000e-\u001f\u007f-\u009f]/g;

/**
 * Text a tool writes as a block of a file, such as a card's content or a
 * result: LF line ends, no control characters other than tab and newline, no
 * line that starts with `## ` (the files' entry heading, so it becomes
 * `### `), and no trailing whitespace on a line or at the end.
 */
export function blockText(text: string): string {
  return text
    .replace(/\r\n/g, "\n")
    .replace(BLOCK_CONTROLS, "")
    .split("\n")
    .map((line) => {
      const clean = line.trimEnd();
      return clean.startsWith("## ") ? `#${clean}` : clean;
    })
    .join("\n")
    .trimEnd();
}

/** The headings Upstairs writes in a run's text: what a run reports and how it was answered. */
const OWN_HEADING = /^### (?=(?:Done|Kept open|Finishes|Blocked)\b)/gm;

/**
 * Text a tool writes into a run (`blockText`): a line that reads like one of Upstairs' own
 * headings goes one level down, words kept, so a tool's text never reports, confirms or
 * answers anything.
 */
export function runText(text: string): string {
  return blockText(text).replace(OWN_HEADING, "#### ");
}

/**
 * Text a tool writes as one line, such as a title or a source: no control
 * characters, no `**`, every run of whitespace one space, trimmed.
 */
export function lineText(text: string): string {
  return text.replace(LINE_CONTROLS, "").replace(/\*\*/g, "").replace(/\s+/g, " ").trim();
}
