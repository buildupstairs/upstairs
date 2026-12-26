import { toolNameOf, type Run } from "@upstairs/core";
import { copy } from "./copy.ts";
import { cleanLine } from "./text.ts";
import { MAX_COMMITS, type GitNote, type GitWeek } from "./week-git.ts";
import type { Change, Placed, PlacedTopic } from "./week-match.ts";

// The lines `npx upstairs week` prints. Every text from git or upstairs/ goes through cleanLine.

const c = copy.week.report;

/** What the changes are held against: the plan's items, or the goals the founder typed. */
export type Against = "plan" | "goals";
/** The time the report is about, as its first and its last line say it. */
export type Period = { title: string; mine: string };
export type Report = {
  period: Period;
  against: Against;
  placed: Placed;
  branches: GitWeek["branches"];
  notes: GitNote[];
};

/** The most lines of a group, and of the whole report. */
const GROUP_LINES = 5;
const SCREEN_LINES = 40;
const TEXT_CHARS = 72;
const IDEA_CHARS = 40;

function short(text: string, max = TEXT_CHARS): string {
  const chars = Array.from(cleanLine(text));
  return chars.length <= max
    ? chars.join("")
    : `${chars
        .slice(0, max - 3)
        .join("")
        .trimEnd()}...`;
}

type Line = { text: string; guess: boolean };
const sure = (text: string): Line => ({ text, guess: false });
const guess = (text: string): Line => ({ text, guess: true });

/** Lines under one heading, best first; equal ones are one entry with its count. */
type Group = {
  head: string[];
  entries: { text: string; guess: boolean; count: number }[];
  /** The line for what is left out. */
  more: (count: number, guesses: number) => string;
  /** The entries that show, at first and at most: a plan item keeps two when others shrink. */
  least: number;
};

function group(
  head: string[],
  lines: Line[],
  least: number,
  more = c.more as Group["more"],
): Group {
  const entries = new Map<string, Group["entries"][number]>();
  for (const { text, guess: isGuess } of lines) {
    const known = entries.get(text);
    if (known === undefined) entries.set(text, { text, guess: isGuess, count: 1 });
    else known.count += 1;
  }
  return { head, entries: [...entries.values()], more, least };
}

/** A group with its first `max` entries; `tight` puts the count of the rest on the last of them. */
function groupLines({ head, entries, more }: Group, max: number, tight: boolean): string[] {
  const shown = entries.slice(0, max).map((e) => c.line(e.text, e.count));
  const left = entries.slice(max);
  if (left.length === 0) return [...head, ...shown];
  const count = (of: Group["entries"]): number => of.reduce((sum, e) => sum + e.count, 0);
  const rest = more(count(left), count(left.filter((e) => e.guess)));
  if (!tight) return [...head, ...shown, c.moreLine(rest)];
  return [...head, ...shown.slice(0, -1), `${shown.at(-1) ?? ""}, ${rest}`];
}

/** Who logged a run, as runs.md says it, by the names the Desk uses. */
const loggedBy = (source: string): string =>
  short(toolNameOf(cleanLine(source), c.tools), IDEA_CHARS);

const logged = (run: Run): string =>
  c.logged(loggedBy(run.source), run.status === "blocked", short(run.task));

function topicGroup(placed: PlacedTopic, against: Against): Group {
  const { topic, logged: reports, named, loggedGuesses, guesses, general } = placed;
  const lines = [
    ...reports.map((r) => sure(logged(r))),
    ...named.map((n) => sure(short(n.subject))),
    ...loggedGuesses.map((r) => guess(c.looksLike(logged(r)))),
    ...guesses.map((g) => guess(c.looksLikeBy(short(g.change.subject), g.words))),
  ];
  const nothing = general ? c.tooGeneral(against) : c.nothing(against);
  const title = c.topic(topic.id, short(topic.text), topic.done);
  return group(lines.length === 0 ? [title, nothing] : [title], lines, 2);
}

function parkedLines({ placed }: Report): Line[] {
  const said = (changes: Change[]): string => short(changes[0]?.subject ?? "", IDEA_CHARS);
  return placed.parked.map(({ idea, named, guesses }) => {
    const [id, text] = [idea.id, short(idea.text, IDEA_CHARS)];
    const near = guesses.map((g) => g.change);
    // A commit that names the idea is certain; the guesses beside it are then left out.
    return named.length > 0
      ? sure(c.builtNamed(id, text, said(named), named.length - 1))
      : guess(c.builtGuess(id, text, said(near), near.length - 1));
  });
}

// Many AI tools name their branches after themselves. A branch does not say who did the work, so
// that part of its name is left out.
const TOOL_PREFIX =
  /^(claude|claude-code|codex|chatgpt|openai|copilot|cursor|gemini|jules|devin|aider|windsurf)\//i;
const branchName = (name: string): string => short(name.replace(TOOL_PREFIX, ".../"));

function branchLines({ branches, placed }: Report): Line[] {
  return branches
    .map(({ name, ids }) => ({ name, count: ids.filter((id) => placed.counted.has(id)).length }))
    .filter((b) => b.count > 0)
    .sort((a, b) => b.count - a.count || ((a.name ?? "") < (b.name ?? "") ? -1 : 1))
    .map((b) => sure(c.branch(b.name === undefined ? c.detached : branchName(b.name), b.count)));
}

const NOTES: Record<GitNote, string> = {
  shallow: c.shallow,
  truncated: c.truncated(MAX_COMMITS),
  noFiles: c.noFiles,
  noMain: c.noMain,
};
export const noteLines = (notes: GitNote[]): string[] => notes.map((n) => NOTES[n]);

/** The sections in their order, each a list of groups; an empty one is left out. */
function sections(report: Report, compact: boolean): Group[][] {
  const { placed, against } = report;
  const off = [
    ...placed.restLogged.map((r) => sure(logged(r))),
    ...placed.rest.map((r) => sure(short(r.subject))),
  ];
  const all = placed.items.map((item) => topicGroup(item, against));
  // With many items, those without any work share one line at the end.
  const empty = placed.items.filter((_, i) => all[i]?.entries.length === 0).map((i) => i.topic.id);
  const items = compact ? all.filter((g) => g.entries.length > 0) : all;
  if (compact && empty.length > 0) items.push(group([c.nothingFor(empty)], [], 0));
  if (all.length === 0) items.push(group([copy.status.noItems], [], 0));
  const beside = [
    group([c.off(against)], off, 2),
    group([c.built], parkedLines(report), 2, c.moreIdeas),
    group([c.branches], branchLines(report), 2, c.moreBranches),
  ];
  return [items, ...beside.filter((g) => g.entries.length > 0).map((g) => [g])];
}

/** Each section after a blank line; `shows` says how many entries of each group show. */
const layout = (parts: Group[][], shows: Map<Group, number>, tight: boolean): string[] =>
  parts.flatMap((part) => [
    "",
    ...part.flatMap((g) => groupLines(g, shows.get(g) ?? g.least, tight)),
  ]);

/**
 * The sections on at most `room` lines. Every group starts with its least entries, and then each
 * in turn gets one more, the items first, for as long as there is room. When even the least does
 * not fit, the counts move behind the last entry, then what stands beside the plan and the items
 * without work take one line, and only a plan with very many items goes past the room.
 */
function fitted(report: Report, room: number): string[] {
  for (const { tight, compact, beside } of [
    { tight: false, compact: false, beside: 2 },
    { tight: true, compact: false, beside: 2 },
    { tight: true, compact: true, beside: 1 },
  ]) {
    const parts = sections(report, compact);
    const all = parts.flat();
    const shows = new Map(
      all.map((g) => [g, parts[0]?.includes(g) ? g.least : Math.min(g.least, beside)]),
    );
    if (layout(parts, shows, tight).length > room && !compact) continue;
    for (let max = 2; max <= GROUP_LINES; max++) {
      for (const g of all) {
        const now = shows.get(g) ?? 0;
        if (now >= max || g.entries.length <= now) continue;
        shows.set(g, max);
        if (layout(parts, shows, tight).length > room) shows.set(g, now);
      }
    }
    return layout(parts, shows, tight);
  }
  return [];
}

/** The report. The last line is for sharing: counts only. */
export function reportLines(report: Report): string[] {
  const { period, against, placed, notes } = report;
  const { named, guessed, rest } = placed;
  const total = c.total(placed.total, !notes.includes("truncated"));
  const hasGuess =
    placed.items.some((i) => i.guesses.length + i.loggedGuesses.length > 0) ||
    placed.parked.some((p) => p.named.length === 0);
  const top = [c.head(period.title, total), ...(hasGuess ? [c.guess] : []), ...noteLines(notes)];
  const end = [
    "",
    c.share,
    against === "plan"
      ? c.sharePlan(period.mine, total, named, guessed, rest.length)
      : c.shareGoals(period.mine, total, guessed, placed.items.length, rest.length),
  ];
  return [...top, ...fitted(report, SCREEN_LINES - top.length - end.length), ...end];
}
