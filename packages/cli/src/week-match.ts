import type { ParkedIdea, Run } from "@upstairs/core";
import { localDate } from "@upstairs/core";

// What belongs to which plan item in `npx upstairs week`, with no I/O. Three grades that never
// mix: a run in runs.md that names the item is a report, a commit that names its id is certain,
// and a match by words is a guess. A miss is better than a false match, everywhere here.

/** One change: a commit, with its rebased copies already counted as one (week-git.ts). */
export type Change = {
  id: string;
  subject: string;
  files: string[];
  /** When it was written, in seconds: the author's date, which a rebase keeps. */
  time: number;
  /** It touches nothing but upstairs/ and AGENTS.md. */
  own: boolean;
};

/** The words of a text worth matching on: from the stem to the word as it was typed. */
export type Words = ReadonlyMap<string, string>;
/** A plan item, or a goal the founder typed, that changes can belong to. */
export type Topic = { id: string; text: string; words: Words; done: boolean };

export type Guess = { change: Change; words: string[]; score: number };
export type PlacedTopic = {
  topic: Topic;
  /** Runs that name the item. */
  logged: Run[];
  /** Commits that name the item's id. */
  named: Change[];
  /** Runs that name no item of this plan and share words with this one. */
  loggedGuesses: Run[];
  guesses: Guess[];
  /** No word of it says anything alone this week. */
  general: boolean;
};
export type PlacedIdea = { idea: ParkedIdea; named: Change[]; guesses: Guess[] };
export type Placed = {
  items: PlacedTopic[];
  rest: Change[];
  restLogged: Run[];
  parked: PlacedIdea[];
  /** The ids of the changes that count, and how many are on the plan by id and by a guess. */
  counted: ReadonlySet<string>;
  total: number;
  named: number;
  guessed: number;
};

const listed = (words: string): string[] => words.split(/\s+/).filter(Boolean);

// Words too common in goals, commits or paths to say which goal a change belongs to. The second
// part is the small words of the languages a founder may write a plan in besides English.
const COMMON = new Set(
  listed(`
    a an and are as at be by for from get got have in into is it its my no not of on or our out
    so that the their them this to up we with without your i all any more most new first last
    next week day today add adds make makes build ship launch start finish fix update improve
    change create set use work working do done feat chore refactor docs app src lib page file
    test one two three four five six seven eight nine ten

    about above across after again against almost along already also although always among another
    around away back because been before behind being below between both but can cannot could did
    does doing down during each either else enough even ever every few go goes going gone had has
    he her here him his how however if instead just keep keeps know let like little look many may
    maybe me might mine more much must near need needs neither never no nobody none nor nothing now
    off often once only onto other others over own per put puts quite rather read reads really run
    runs same say says see seen she should since some something soon still such take takes tell
    than then there these they thing things those though through till together too toward towards
    try turn under until upon us use using very want wants was way were what when where whether
    which while who whole whom whose why will within would year yet yes yesterday tomorrow today
    month months weeks years time times

    january february march april may june july august september october november december
    jan feb mar apr jun jul aug sep sept oct nov dec
    monday tuesday wednesday thursday friday saturday sunday mon tue tues wed thu thur thurs fri sat sun

    der die das den dem des ein eine einen einem einer und oder mit fur auf aus bei bis von vom
    zu zum zur im am ist sind nicht auch als wie nach uber unter durch neue neuen neuer
    jede jeden jedes noch nur vor wieder wenn dann alle kein keine lesen machen
    januar februar marz mai juni juli oktober dezember
    montag dienstag mittwoch donnerstag freitag samstag sonntag
    le la les un une et ou avec pour sur dans par du de au aux est pas plus
    el los las una y con para por en del al es mas
    het een van voor met naar op te
  `),
);

/** A rough English stem, for goals and commits alike: pricing and price both give "pric". */
function stem(word: string): string {
  let s = word;
  if (s.length > 4 && s.endsWith("ies")) s = `${s.slice(0, -3)}y`;
  else if (s.length > 3 && s.endsWith("s") && !s.endsWith("ss")) s = s.slice(0, -1);
  const cut = s.replace(/(ing|ed|ment)$/, "");
  if (cut !== s && cut.length >= 3) s = cut.replace(/([gmnpt])\1$/, "$1");
  return s.length > 3 && s.endsWith("e") ? s.slice(0, -1) : s;
}

// People, business and to-do words turn up in any history, so one of them alone says nothing.
const WEAK = new Set(
  listed(`
    founder customer user client people person team talk call get first set meet meeting open
    web business company product sell sale
    send write publish release draft prepare review check show plan move
  `).map(stem),
);

function split(text: string): string[] {
  return text
    .replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

/** The stems a text holds, and each neighbouring pair joined, so "sign-up" meets "signup". */
function stems(text: string): Set<string> {
  const words = split(text);
  const pairs = words.slice(1).map((word, i) => `${words[i]}${word}`);
  return new Set([...words, ...pairs].map(stem));
}

export function goalWords(goal: string): Words {
  const words = split(goal);
  const found = new Map<string, string>();
  for (let i = 0; i < words.length; i++) {
    const word = words[i] ?? "";
    // "sign up" means signing up, not "sign": it meets "signup" and "sign-up" only.
    if (word === "sign" && words[i + 1] === "up") {
      found.set(stem("signup"), "sign up");
      i++;
      continue;
    }
    const counts = word.length > 1 && !/^\d+$/.test(word);
    if (counts && !COMMON.has(word) && !COMMON.has(stem(word))) found.set(stem(word), word);
  }
  return found;
}

const NONE: ReadonlySet<string> = new Set();

/**
 * Whether no word of the text says anything alone, so a guess needs two of them. `frequent` holds
 * the stems that stand in many of the week's changes.
 */
export const tooGeneral = (words: Words, frequent = NONE): boolean =>
  [...words.keys()].every((k) => WEAK.has(k) || frequent.has(k));

/**
 * How many of the week's changes may hold a word before it says nothing alone, as a product's
 * name in nearly every message does. In a small week that is most of them, since a week may well
 * be about one thing; the more changes there are, the smaller the share: 13 of 20, 47 of 250.
 */
const frequentFrom = (changes: number): number => 3 * Math.sqrt(changes);

/** The stems of the items and ideas that stand in many of the changes, message or file name. */
function frequentStems(texts: readonly Words[], reads: readonly ReadStems[]): Set<string> {
  const limit = frequentFrom(reads.length);
  const count = (key: string): number =>
    reads.reduce((n, r) => (r.inSubject.has(key) || r.inFiles.has(key) ? n + 1 : n), 0);
  return new Set([...new Set(texts.flatMap((t) => [...t.keys()]))].filter((k) => count(k) > limit));
}

/** A text with more words than this has one in common with almost anything. */
const LONG_TEXT = 5;

type Match = { score: number; words: string[]; inMessage: number };
const NO_MATCH: Match = { score: 0, words: [], inMessage: 0 };

/** The stems of a change, read once and then held against every item and idea. */
export type ReadStems = { inSubject: ReadonlySet<string>; inFiles: ReadonlySet<string> };
export const readStems = (change: { subject: string; files: string[] }): ReadStems => ({
  inSubject: stems(change.subject),
  inFiles: stems(change.files.map((f) => f.replace(/\.[^./]+$/, "")).join(" / ")),
});

/** What a weak word adds to a match: enough to order two of them, never to beat a real word. */
const WEAK_POINTS = 0.5;

/** How well a change fits: a word in its message counts twice a word in a file name. */
export function matchWords(
  words: Words,
  { inSubject, inFiles }: ReadStems,
  frequent = NONE,
): Match {
  const match: Match = { score: 0, words: [], inMessage: 0 };
  let strong = false;
  for (const [key, word] of words) {
    const said = inSubject.has(key);
    if (!said && !inFiles.has(key)) continue;
    const isWeak = WEAK.has(key) || frequent.has(key);
    match.words.push(word);
    match.score += isWeak ? WEAK_POINTS : said ? 2 : 1;
    if (said) match.inMessage += 1;
    strong ||= !isWeak;
  }
  if (!strong && match.inMessage < 2) return NO_MATCH;
  return words.size > LONG_TEXT && match.words.length < 2 ? NO_MATCH : match;
}

/**
 * Whether a message names a plan item or an idea by its id, such as P3 or I2. P1 to P3 are
 * priorities too, so the id counts only where a message says what it belongs to: at its start, in
 * brackets, before a colon or after "for" and the like. "No P3 bug" names no item.
 */
export function namesId(subject: string, id: string): boolean {
  if (!/^[PI][1-9]\d*$/.test(id) || !subject.includes(id)) return false;
  const whole = `${id}(?![\\p{L}\\p{N}_-]|\\.\\d|\\s+(?:bug|issue|finding|error|problem|incident|priority|severity))`;
  const places = [
    `^(?:[PI]\\d+[\\s,/&+]+)*${whole}`,
    `[(\\[](?:[^()[\\]]*[\\s,/&+])?${whole}(?:\\s*[,/&+][^()[\\]]*)?\\s*[)\\]]`,
    `(?<![\\p{L}\\p{N}_-])${whole}:`,
    `\\b(?:for|item|closes|finishes|towards?|part of)\\s+${whole}`,
  ];
  return places.some((place) => new RegExp(place, "u").test(subject));
}

/** The longest part of an idea that is matched: the rest is detail. */
const TOPIC_CHARS = 300;

export const topic = (id: string, text: string, done = false): Topic => ({
  id,
  text,
  words: goalWords(text.slice(0, TOPIC_CHARS)),
  done,
});

const ideaWords = (idea: ParkedIdea): Words => goalWords(idea.text.slice(0, TOPIC_CHARS));

type Best<T> = Match & { on: T | undefined };

/** The best fit, on a tie the first. */
function best<T>(
  candidates: readonly T[],
  words: (c: T) => Words,
  change: ReadStems,
  frequent: ReadonlySet<string>,
): Best<T> {
  let found: Best<T> = { ...NO_MATCH, on: undefined };
  for (const on of candidates) {
    const match = matchWords(words(on), change, frequent);
    if (match.score > found.score) found = { ...match, on };
  }
  return found;
}

const UPKEEP = 2;
/** What a founder wants to see first: features, then all else, and docs, tests and upkeep last. */
function kind({ subject }: Change): number {
  if (/^feat\b/i.test(subject)) return 0;
  return /^(docs|test|chore|ci|build|style|refactor)(\([^)]*\))?!?:/i.test(subject) ? UPKEEP : 1;
}

/** Puts each change and each run of the week where it belongs. */
export function place(week: {
  items: readonly Topic[];
  ideas: readonly ParkedIdea[];
  changes: readonly Change[];
  runs: readonly Run[];
}): Placed {
  const reads = new Map(week.changes.map((change) => [change, readStems(change)]));
  const frequent = frequentStems(
    [...week.items.map((t) => t.words), ...week.ideas.map(ideaWords)],
    week.changes.filter((change) => !change.own).flatMap((change) => reads.get(change) ?? []),
  );
  const items: PlacedTopic[] = week.items.map((t) => ({
    topic: t,
    logged: [],
    named: [],
    loggedGuesses: [],
    guesses: [],
    general: tooGeneral(t.words, frequent),
  }));
  const ideas = week.ideas
    .filter((i) => i.status === "open")
    .map((idea) => ({
      idea,
      words: ideaWords(idea),
      named: [] as Change[],
      guesses: [] as Guess[],
    }));
  const rest: Change[] = [];
  const restLogged: Run[] = [];
  const counted = new Set<string>();
  let named = 0;
  let guessed = 0;

  for (const change of week.changes) {
    const byId = items.filter((i) => namesId(change.subject, i.topic.id));
    if (byId.length > 0) {
      for (const item of byId) item.named.push(change);
      counted.add(change.id);
      named += 1;
      continue;
    }
    // A change to the plan or the parked ideas shares their words without building any of them.
    if (change.own) continue;
    counted.add(change.id);
    const read = reads.get(change) ?? readStems(change);
    const item = best(items, (i) => i.topic.words, read, frequent);
    // Built anyway means built after it was parked.
    const day = localDate(new Date(change.time * 1000));
    const parked = ideas.filter((i) => i.idea.date <= day);
    const parkedById = parked.find((i) => namesId(change.subject, i.idea.id));
    const idea = best(parked, (i) => i.words, read, frequent);
    const { on, score, words } = item;
    if (parkedById !== undefined) {
      parkedById.named.push(change);
      rest.push(change);
    } else if (idea.on !== undefined && idea.inMessage > 0 && idea.score > score) {
      idea.on.guesses.push({ change, words: idea.words, score: idea.score });
      rest.push(change);
    } else if (on !== undefined) {
      on.guesses.push({ change, words, score });
      guessed += 1;
    } else rest.push(change);
  }

  for (const run of week.runs) {
    const names = items.find((i) =>
      run.plan_item === undefined ? namesId(run.task, i.topic.id) : run.plan_item === i.topic.id,
    );
    if (names !== undefined) {
      names.logged.push(run);
      continue;
    }
    const near = best(
      items,
      (i) => i.topic.words,
      readStems({ subject: run.task, files: [] }),
      frequent,
    );
    if (near.on === undefined) restLogged.push(run);
    else near.on.loggedGuesses.push(run);
  }

  for (const list of [...items, ...ideas]) {
    list.guesses.sort(
      (a, b) =>
        Number(kind(a.change) === UPKEEP) - Number(kind(b.change) === UPKEEP) ||
        b.score - a.score ||
        kind(a.change) - kind(b.change),
    );
  }
  rest.sort((a, b) => kind(a) - kind(b));
  return {
    items,
    rest,
    restLogged,
    parked: ideas
      .filter((i) => i.named.length + i.guesses.length > 0)
      .map(({ idea, named: byId, guesses }) => ({ idea, named: byId, guesses })),
    counted,
    total: counted.size,
    named,
    guessed,
  };
}
