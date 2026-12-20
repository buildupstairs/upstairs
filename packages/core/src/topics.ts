// The five company topics of the minimum loop (C3 1.1; plan 2026-12-14-rc-minimum-loop, Task 1).
// Each is an ordinary memory file of fact lines with no headings, so capture, store_fact and
// search_memory stay as they are. A topic's meaning sits in its slug. In `quality` and `lessons`
// each line starts with its scope: a kind of work or an agent's slug, or "All", then a colon.
// The brief builder filters on that prefix; doctor names a line without a known one.

import { type Fact, readFact } from "./mcp/tools/shared.ts";

export const COMPANY_TOPICS = Object.freeze([
  "brand-voice",
  "brand-avoid",
  "brand-visual",
  "quality",
  "lessons",
] as const);

export type CompanyTopic = (typeof COMPANY_TOPICS)[number];

/** The topics whose lines must start with a scope. */
export const SCOPED_TOPICS: readonly CompanyTopic[] = Object.freeze(["quality", "lessons"]);

export type LineScope = { kind: "all" } | { kind: "named"; name: string } | { kind: "none" };

/** The longest scope before the colon, in characters, and its most words. */
const SCOPE_MAX = 40;
const SCOPE_WORDS = 4;
/** A scope is letters, digits, spaces and hyphens, starting with a letter or a digit. */
const SCOPE = /^[\p{L}\p{N}][\p{L}\p{N} -]*$/u;

/**
 * The scope a line opens with: "All: …" applies to every kind or agent, "Article: …" or
 * "wren: …" to that one. A line with no colon, an empty scope or a sentence before its first
 * colon has none. The name is lower-cased and trimmed, so "Article" and "article" match.
 */
export function lineScope(line: string): LineScope {
  const at = line.indexOf(":");
  if (at <= 0) return { kind: "none" };
  const name = line.slice(0, at).trim().toLowerCase();
  if (
    name === "" ||
    name.length > SCOPE_MAX ||
    !SCOPE.test(name) ||
    name.split(/\s+/).length > SCOPE_WORDS
  )
    return { kind: "none" };
  return name === "all" ? { kind: "all" } : { kind: "named", name };
}

/** A topic's file in the company folder, relative to `upstairs/`. */
export function topicPath(topic: CompanyTopic): string {
  return `memory/${topic}.md`;
}

/**
 * The lines of a topic's facts that the brief would leave out for want of a known scope: in
 * `quality` a line with no scope, in `lessons` a line whose scope is neither "All" nor one of
 * `agents` (slugs, any case). The brand topics need no scope. Each line is given as its text,
 * without the list dash and the origin suffix. With `kinds` (the kinds of work a task can have,
 * lower case), a `quality` line whose scope is no kind of them is named too, as "Alle: …" or
 * "Artikel: …" would be: the brief drops it. Without `kinds`, any named scope passes.
 */
export function topicLineIssues(
  topic: CompanyTopic,
  facts: string,
  agents: readonly string[],
  kinds?: readonly string[],
): string[] {
  return topicLineFacts(topic, facts, agents, kinds).map((fact) => fact.text);
}

/**
 * The same lines as `topicLineIssues`, each as the fact it reads, origin included, so doctor
 * can tell a founder's line from an agent's (decision 761): the founder decides how a line of
 * the founder's changes.
 */
export function topicLineFacts(
  topic: CompanyTopic,
  facts: string,
  agents: readonly string[],
  kinds?: readonly string[],
): Fact[] {
  if (!SCOPED_TOPICS.includes(topic)) return [];
  const slugs = new Set(agents.map((slug) => slug.toLowerCase()));
  const kindSet = kinds === undefined ? null : new Set(kinds.map((kind) => kind.toLowerCase()));
  const issues: Fact[] = [];
  for (const raw of facts.split("\n")) {
    const fact = readFact(raw);
    if (fact === undefined) continue;
    const scope = lineScope(fact.text);
    if (scope.kind === "all") continue;
    if (
      scope.kind === "named" &&
      (topic === "quality" ? kindSet === null || kindSet.has(scope.name) : slugs.has(scope.name))
    )
      continue;
    issues.push(fact);
  }
  return issues;
}
