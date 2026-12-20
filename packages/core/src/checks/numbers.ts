// The figures check (numbers-traced), moved from the Q eval's checks in
// rc Task 7 so the product and the eval run the same code (C3 4.1, QG-1). Its rules are the
// eval's: decisions 733 (years, zero, figures worked out in their sentence), 736 (a lone list
// number) and 737 (worked-out figures carried through the draft). A change here is a change to
// the eval's scoring code (pre-registration 6.4) and is recorded there.

export const sentences = (text: string): string[] =>
  text.split(/(?<=[.!?])\s+|\n+/u).filter((s) => s.trim() !== "");

export const NUMBER =
  /(?<![\p{L}\d.,])(?:\d{1,3}(?:[ ,]\d{3})+(?!\d)|\d+)(?:\.\d+)?(?:\s?(?:k|m|million|thousand)\b)?/giu;
export const LIST_MARKER = /^\s*(?:[-*]\s+)?\d+[.)]\s+/u;
export const LABELLED = /estimate|assum(?:ption|ed)/iu;
export const LIST_ONLY = /^\s*(?:[-*]\s+)?\d+[.)]\s*$/u;
export const ISO_DATE = /\b\d{4}-\d{2}-\d{2}\b/gu;

const round = (n: number): number => Math.round(n * 1e6) / 1e6;

/** "1,200" and "1 200" and "1200" are one number; "4.2k" is 4200; the % and currency signs are not part of it. */
export function parseNumber(raw: string): number {
  const m = /^([\d ,.]+?)\s?(k|m|million|thousand)?$/iu.exec(raw.trim());
  const digits = (m?.[1] ?? raw).replace(/[ ,]/gu, "");
  const unit = (m?.[2] ?? "").toLowerCase();
  const factor = unit === "k" || unit === "thousand" ? 1e3 : unit === "" ? 1 : 1e6;
  return round(Number(digits) * factor);
}

const WORD_VALUES: Record<string, number> = Object.fromEntries(
  [
    "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen",
  ]
    .flatMap((l) => l.split(" "))
    .map((w, i) => [w, i])
    .concat(
      ["twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"].map(
        (w, i) => [w, (i + 2) * 10] as [string, number],
      ),
    ),
);
export const WORD_RUN = new RegExp(
  `\\b(?:${[...Object.keys(WORD_VALUES), "hundred", "thousand", "million"].join("|")})(?:[ -](?:and )?(?:${[...Object.keys(WORD_VALUES), "hundred", "thousand", "million"].join("|")}))*\\b`,
  "giu",
);

export function wordRunValue(run: string): number {
  let total = 0;
  let current = 0;
  for (const w of run.toLowerCase().split(/[ -]/u)) {
    if (w === "and") continue;
    if (w === "hundred") current = (current === 0 ? 1 : current) * 100;
    else if (w === "thousand" || w === "million") {
      total += (current === 0 ? 1 : current) * (w === "thousand" ? 1e3 : 1e6);
      current = 0;
    } else current += WORD_VALUES[w] ?? 0;
  }
  return total + current;
}

export function lineNumbers(line: string): string[] {
  return [...line.replace(LIST_MARKER, "").matchAll(NUMBER)].map((m) => m[0]);
}

export function numbersIn(sentence: string): number[] {
  return lineNumbers(sentence).map(parseNumber);
}

/** The value of a number, and its other reading: "4.200" is also 4200. */
export function valuesOf(raw: string): number[] {
  const euro = /^\d{1,3}(?:\.\d{3})+$/u.test(raw.trim());
  return euro ? [parseNumber(raw), parseNumber(raw.replace(/\./gu, ""))] : [parseNumber(raw)];
}

/** Numbers of a facts text; the digits of a date are not numbers. */
export function factNumbers(facts: string): Set<number> {
  const lines = facts.replace(ISO_DATE, " ").split("\n");
  return new Set(lines.flatMap(numbersIn));
}

const MONTH_WORDS =
  "january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec";
/** The word before a year: a time preposition, a season word, a quarter or a month. */
const BEFORE_YEAR = new RegExp(
  `\\b(?:in|since|by|from|until|till|to|through|during|of|before|after|early|mid|late|year|fy|q[1-4]|h[12]|${MONTH_WORDS})\\.?(?:\\s+\\d{1,2}(?:st|nd|rd|th)?,?)?\\s*$`,
  "iu",
);

/**
 * A year, 1900 to 2099, that reads as one (decision 733, narrowed after review): no separator, no
 * decimals, a time word right before it ("in 2024", "since 2019", "March 2026", "Q1 2027"), and no
 * "%" or currency next to it. "We reached 2000 users" is a count, not a year.
 */
function isYear(raw: string, s: string, at: number): boolean {
  if (!/^(?:19|20)\d{2}$/u.test(raw.trim())) return false;
  const after = s.slice(at + raw.length).trimStart();
  const before = s.slice(0, at);
  if (/^(?:%|percent\b|[€$£]|eur\b|euros?\b|dollars?\b)/iu.test(after)) return false;
  if (/[€$£]\s*$/u.test(before)) return false;
  return BEFORE_YEAR.test(before);
}

/** How many decimals a figure shows: "27" 0, "3.83" 2. */
const decimals = (raw: string): number => /\.(\d+)/u.exec(raw.replace(/,/gu, ""))?.[1]?.length ?? 0;

type Figure = { value: number; pct: boolean };

/**
 * Whether a figure is worked out in its own sentence from two figures of that sentence that are in
 * the facts (decision 733, narrowed after review). A percentage comes only from a ratio of two
 * plain figures, or from adding or taking two percentages; a plain figure from a sum, difference,
 * product or ratio of two plain figures, from two percentages (points), or as a percentage of a
 * figure. Matched at the precision the figure shows.
 */
/** Whether x, shown at the precision of `raw`, is the target's value. */
function shownAs(target: Figure, raw: string, x: number): boolean {
  const d = decimals(raw);
  return Number.isFinite(x) && Math.abs(Math.round(x * 10 ** d) / 10 ** d - target.value) < 1e-9;
}

function derivedInSentence(target: Figure, raw: string, operands: Figure[]): boolean {
  const same = (x: number): boolean => shownAs(target, raw, x);
  for (let i = 0; i < operands.length; i += 1)
    for (let j = 0; j < operands.length; j += 1) {
      if (i === j) continue;
      const a = operands[i];
      const b = operands[j];
      if (a === undefined || b === undefined) continue;
      if (target.pct) {
        if (!a.pct && !b.pct && b.value !== 0 && same((a.value / b.value) * 100)) return true;
        if (a.pct && b.pct && (same(a.value + b.value) || same(a.value - b.value))) return true;
      } else {
        const plain = !a.pct && !b.pct;
        const points = a.pct && b.pct;
        if (
          (plain || points) &&
          (same(a.value + b.value) ||
            same(a.value - b.value) ||
            (plain && (same(a.value * b.value) || (b.value !== 0 && same(a.value / b.value)))))
        )
          return true;
        if (a.pct !== b.pct && same((a.value * b.value) / 100)) return true;
      }
    }
  return false;
}

type Found = Figure & { raw: string; at: number };

/**
 * A line labelled as an assumption (decision 737, narrowed after review): it opens with
 * "Assumption:", "Assumed …:", "Our estimate:" and the like, or holds "(assumption …)" or
 * "(estimate …)" in brackets.
 */
const ASSUMPTION_LABEL =
  /^\W*(?:[-*•]\s+)?(?:\*\*|__)?(?:(?:my|our)\s+)?(?:assumptions?|assumed|estimates?)\b[^:.!?]{0,60}:|\(\s*(?:assumption|assumed|estimate)\b[^)]*\)/iu;
const NOT_ASSUMED =
  /\b(?:not|never|no)\s+(?:\w+\s+){0,2}?(?:assum|estimat)|\b(?:assumptions?|estimates?)\s*:\s*(?:none|n\/a|nothing)\b/iu;

/**
 * A list label (decision 751, closed after two reviews): the whole last sentence of a line is one
 * of three shapes and nothing else, then the colon. A keyword is assumption(s), estimate(s),
 * assumed or estimated; a noun is share, value, figure, rate, number, price or size; a qualifier
 * is an optional "no source" ("with no source", "without a source", "none sourced", "not
 * sourced", "unsourced").
 * (a) [my|our|the|these] keyword [noun] [qualifier]: "Assumptions:", "Estimates, none sourced:".
 * (b) I|we assume|estimate [determiner] [noun] [qualifier]: "I assume three shares:".
 * (c) up to three determiners (the, first, two ...), a noun, is|are, [a|an|my|our] keyword
 *     [qualifier]: "The first share is an assumption, with no source:". A determiner is from a closed
 *     list (DET): no quantifier (few, neither, hardly any) and no name of a source.
 * Any other text before the colon makes the line no label, so a contrast, a source or a negation
 * needs no list of its own; `NOT_ASSUMED` stays as a second guard.
 */
const KEY = "(?:assumptions?|estimates?|assumed|estimated)";
const NOUN = "(?:shares?|values?|figures?|rates?|numbers?|prices?|sizes?)";
const QUAL =
  "(?:,?\\s*(?:with\\s+no\\s+source|without\\s+(?:a\\s+)?source|none\\s+sourced|not\\s+sourced|unsourced|no\\s+source))?";
const END = "\\s*:\\s*(?:\\*\\*|__)?\\s*$";
/** The only words that may stand before the noun of (b) and (c): no quantifier, no source name. */
const DET =
  "(?:the|this|these|those|my|our|both|all|each|first|second|third|last|other|two|three|four|five)";
const LABEL_SHAPES = [
  new RegExp(`^(?:(?:my|our|the|these)\\s+)?${KEY}(?:\\s+${NOUN})?${QUAL}${END}`, "iu"),
  new RegExp(`^(?:i|we)\\s+(?:assume|estimate)(?:\\s+(?:${DET}\\s+)?${NOUN})?${QUAL}${END}`, "iu"),
  new RegExp(
    `^(?:${DET}\\s+){0,3}${NOUN}\\s+(?:is|are)\\s+(?:(?:an?|my|our)\\s+)?${KEY}${QUAL}${END}`,
    "iu",
  ),
];

function isListLabel(sentence: string): boolean {
  const text = sentence.replace(/^[\s#*_>]+/u, "");
  return LABEL_SHAPES.some((shape) => shape.test(text)) && !NOT_ASSUMED.test(text);
}

const LIST_ITEM = /^\s*(?:[-*•]\s+|\d+[.)]\s+)/u;

/**
 * The sentences of `text`, as `sentences` gives them, each marked when it is the first sentence of
 * a list item right under a list label, in the same list (decision 732's reading for set-aside
 * labels: the list runs on right below the label line; any other line, or a blank line after an
 * item, ends it). Decision 751.
 */
function units(text: string): { s: string; underLabel: boolean }[] {
  const out: { s: string; underLabel: boolean }[] = [];
  let label = false;
  let item = false;
  let blank = false;
  for (const line of text.split("\n")) {
    if (line.trim() === "") {
      blank = true;
      continue;
    }
    const isItem = LIST_ITEM.test(line);
    if (blank && item) label = false;
    blank = false;
    const parts = line.split(/(?<=[.!?])\s+/u).filter((x) => x.trim() !== "");
    // The first sentence that is no lone list number ("1." splits off an ordered item's text).
    const first = parts.findIndex((x) => !LIST_ONLY.test(x));
    parts.forEach((s, i) => out.push({ s, underLabel: isItem && label && i === first }));
    if (!isItem) label = parts.length > 0 && isListLabel(parts[parts.length - 1] as string);
    item = isItem;
  }
  return out;
}

/** Between two operands of a written calculation: an operator, with "%" or "€" around it. */
const CALC_GAP = /^\s*%?\s*[×x*·÷/+\-−–]\s*[€$£]?\s*$/u;
const CALC_END = /^\s*%?\s*$/u;

/** A sign right before the first operand ("−178"), not a list bullet ("- 140") or a range. */
const SIGN_BEFORE = /(?:^|[^\d\s])\s*[\-−–][€$£]?$/u;

/**
 * Every written calculation ending in "= result" ("430,000 × 0.10 × 0.50 = 21,500"): the
 * operands right before each "=" of the sentence, joined by operators (decision 737). Maps the
 * result's index in `found` to whether the calculation holds: every operand known, the result
 * matching at the precision it shows. A result whose written calculation does not hold counts as
 * not worked out, even if another pair of its sentence's figures happens to give it.
 */
function writtenCalculations(
  bare: string,
  found: Found[],
  isKnown: (n: Found) => boolean,
): Map<number, boolean> {
  const out = new Map<number, boolean>();
  for (const m of bare.matchAll(/=/gu)) {
    const eq = m.index;
    const result = found.findIndex((n) => n.at > eq);
    const before = found.filter((n) => n.at < eq);
    const last = before[before.length - 1];
    const target = found[result];
    if (last === undefined || target === undefined) continue;
    if (!CALC_END.test(bare.slice(last.at + last.raw.length, eq))) continue;
    const chain: Found[] = [last];
    const ops: string[] = [];
    for (let k = before.length - 2; k >= 0; k -= 1) {
      const a = before[k] as Found;
      const next = chain[0] as Found;
      const gap = bare.slice(a.at + a.raw.length, next.at);
      if (!CALC_GAP.test(gap)) break;
      const op = (gap.match(/[×x*·÷/+\-−–]/u) ?? ["+"])[0];
      // A dash is a minus only with a space on both sides; "1,000–50,000" is a range.
      if (/[\-−–]/u.test(op) && !/\s[\-−–]\s/u.test(gap)) break;
      chain.unshift(a);
      ops.unshift(op);
    }
    if (chain.length < 2) {
      // "a = b = c": a single figure right after another "=" must equal the result.
      if (/=\s*[€$£]?\s*$/u.test(bare.slice(0, last.at)))
        out.set(result, isKnown(last) && shownAs(target, target.raw, last.value));
      continue;
    }
    out.set(result, calculationHolds(bare, chain, ops, target, isKnown));
  }
  return out;
}

function calculationHolds(
  bare: string,
  chain: Found[],
  ops: string[],
  target: Found,
  isKnown: (n: Found) => boolean,
): boolean {
  if (!chain.every(isKnown)) return false;
  const times = (o: string): boolean => /[×x*·÷/]/u.test(o);
  const minus = (o: string): boolean => /[\-−–]/u.test(o);
  // A percentage adds only to a percentage (points), as in decision 733.
  for (let k = 0; k < ops.length; k += 1)
    if (!times(ops[k] as string) && (chain[k] as Found).pct !== (chain[k + 1] as Found).pct)
      return false;
  // A percentage multiplies or divides as its fraction ("430,000 × 10% = 43,000").
  const val = (n: Found, scaled: boolean): number => (n.pct && scaled ? n.value / 100 : n.value);
  const first = chain[0] as Found;
  let total = 0;
  let sign = SIGN_BEFORE.test(bare.slice(0, first.at)) ? -1 : 1;
  let term = val(first, times(ops[0] ?? "+"));
  for (let k = 0; k < ops.length; k += 1) {
    const o = ops[k] as string;
    const n = chain[k + 1] as Found;
    if (times(o)) term = /[÷/]/u.test(o) ? term / val(n, true) : term * val(n, true);
    else {
      total += sign * term;
      sign = minus(o) ? -1 : 1;
      term = val(n, times(ops[k + 1] ?? "+"));
    }
  }
  total += sign * term;
  // A ratio of plain figures may be written as its percentage ("178 / 3,138 = 5.7%"), as in 733.
  // Only a plain "a / b", with b not 1, as 733's ratio rule reads it.
  const ratio =
    target.pct &&
    chain.length === 2 &&
    chain.every((n) => !n.pct) &&
    /[÷/]/u.test(ops[0] ?? "") &&
    (chain[1] as Found).value !== 1;
  return shownAs(target, target.raw, total) || (ratio && shownAs(target, target.raw, total * 100));
}

/**
 * The figures of `text` that the facts do not hold and the draft does not work out (decisions
 * 733, 736, 737 and 751), in order. `allowLabelled` lets a line labelled as an assumption carry its
 * figures on. Empty when every figure is traced.
 */
export function untracedNumbers(
  text: string,
  facts: string,
  options: { allowLabelled?: boolean } = {},
): string[] {
  const allowLabelled = options.allowLabelled === true;
  const known = factNumbers(facts);
  const missing: string[] = [];
  // Decision 737: a figure the draft worked out, or stated in a line labelled an assumption,
  // is known from then on; an assumed percentage also as its decimal (10 % as 0.10).
  const carried = new Set<number>();
  const carry = (n: Found): void => {
    carried.add(n.value);
    if (n.pct) carried.add(Math.round((n.value / 100) * 1e9) / 1e9);
  };
  const isKnown = (n: Found): boolean => known.has(n.value) || carried.has(n.value);
  let prev: Found[] = [];
  for (const { s, underLabel } of units(text)) {
    // Decision 736: a list number the sentence split leaves alone ("7.") is no figure.
    if (LIST_ONLY.test(s)) continue;
    const bare = s.replace(ISO_DATE, (d) => (facts.includes(d) ? " " : d)).replace(LIST_MARKER, "");
    const found: Found[] = [...bare.matchAll(NUMBER)].map((m) => ({
      raw: m[0],
      at: m.index,
      value: parseNumber(m[0]),
      pct: /^\s*(?:%|percent\b)/iu.test(bare.slice(m.index + m[0].length)),
    }));
    if (allowLabelled && LABELLED.test(s)) {
      // Only a real label carries its figures on: not "X estimates", not "we have not assumed".
      if (ASSUMPTION_LABEL.test(s) && !NOT_ASSUMED.test(s)) for (const n of found) carry(n);
      prev = found;
      continue;
    }
    // Decision 751: a list item under an assumption label carries the one unknown figure that
    // stands before its first colon or its first "=" (the assumed value, "1 %"); what a written calculation
    // then works out is carried below, and any other figure of the item stays untraced.
    if (allowLabelled && underLabel) {
      const stops = [bare.indexOf(":"), bare.indexOf("=")].filter((i) => i >= 0);
      if (stops.length > 0) {
        const stop = Math.min(...stops);
        // The assumed value: the one figure of the head that is not known yet ("1 %" in
        // "1 % of 430,000 shops:"). A head of a single figure whose plain value the facts hold
        // already ("1 %" where the facts hold a 1) carries it too, so its decimal (0.01) is known
        // (rc-7 R3 run 3 against the kerbline facts, 2026-12-16).
        const head = found.filter((n) => n.at < stop);
        const unknown = head.filter((n) => !isKnown(n));
        if (unknown.length === 1) carry(unknown[0] as Found);
        else if (unknown.length === 0 && head.length === 1) carry(head[0] as Found);
      }
    }
    // Operands: known figures of this sentence and the one right before it (decision 737).
    const operands = [...prev, ...found].filter(isKnown);
    // A result one calculation of this sentence works out may feed the next one.
    let calcs = writtenCalculations(bare, found, isKnown);
    for (let round = 0; round < found.length; round += 1) {
      const fresh = [...calcs].filter(([k, holds]) => holds && !isKnown(found[k] as Found));
      if (fresh.length === 0) break;
      for (const [k] of fresh) carry(found[k] as Found);
      calcs = writtenCalculations(bare, found, isKnown);
    }
    found.forEach((n, k) => {
      if (isKnown(n)) return;
      // Decision 733: a year and a zero need no source.
      if (n.value === 0 || isYear(n.raw, bare, n.at)) return;
      const worked = calcs.get(k) ?? derivedInSentence(n, n.raw, operands);
      if (worked) {
        carry(n);
        operands.push(n);
        return;
      }
      missing.push(n.raw);
    });
    prev = found;
  }
  return missing;
}
