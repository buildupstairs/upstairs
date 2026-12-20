// The mode table (C3 2.3; rc Task 3): a task's mode comes from its plan item, then from the
// default of the skill its brief names, then from its role's default. A declared table the
// founder can read picks the mode; no model guesses a task's difficulty (C3 0, rule 2).
// The skill defaults live here, beside the role catalog, because SKILL.md's frontmatter is
// strict and part of the open skill format.

import { MODES, type Mode } from "@upstairs/core";
import type { RoleId } from "./roles.ts";

/** Each curated skill's default mode. The two setup skills run in the founder's own tool only. */
export const SKILL_MODES: Readonly<Record<string, Mode>> = Object.freeze({
  "article-writing": "standard",
  "bug-report": "quick",
  "changelog-post": "quick",
  "community-post": "quick",
  "competitor-snapshot": "standard",
  "faq-entry": "quick",
  "interview-summary": "standard",
  "landing-copy": "standard",
  "launch-checklist": "standard",
  "meeting-notes": "quick",
  "page-audit": "standard",
  "pr-description": "quick",
  "pr-plan": "standard",
  "review-pr": "standard",
  "seo-brief": "standard",
  "support-reply": "quick",
  "test-first": "standard",
  "weekly-review": "standard",
  "writing-rules": "standard",
});

/** Each role's default mode, for a task whose brief names no skill in the table. */
export const ROLE_MODES: Readonly<Record<RoleId, Mode>> = Object.freeze({
  builder: "standard",
  "reviewer-qa": "standard",
  "growth-seo": "standard",
  "content-writer": "standard",
  support: "quick",
  "launch-community": "quick",
  research: "standard",
  "ops-light": "quick",
});

/** The mode a role outside the catalog gets: one ordinary run. */
const FALLBACK_MODE: Mode = "standard";

export type ModeSource = "plan item" | "skill" | "role";

function isMode(value: unknown): value is Mode {
  return typeof value === "string" && (MODES as readonly string[]).includes(value);
}

/** The task's mode and the table row that set it: plan item, then skill, then role (WM-2). */
export function resolveMode(input: { itemMode?: Mode; skill?: string; role: string }): {
  mode: Mode;
  from: ModeSource;
} {
  if (isMode(input.itemMode)) return { mode: input.itemMode, from: "plan item" };
  const skill = input.skill === undefined ? undefined : SKILL_MODES[input.skill];
  if (skill !== undefined && Object.hasOwn(SKILL_MODES, input.skill ?? ""))
    return { mode: skill, from: "skill" };
  const role = Object.hasOwn(ROLE_MODES, input.role) ? ROLE_MODES[input.role as RoleId] : undefined;
  return { mode: role ?? FALLBACK_MODE, from: "role" };
}

// The kind of work (C3 1.8 item 4, 3.2; rc Task 5): which `quality.md` lines and brand topics a
// task's brief carries. A `quality.md` line starts with its kind ("Article: …"), so each kind is
// one lower-case word a founder would write: C3 3.2's article, page, email, memo, design and code,
// and post for a short public post. The skill's kind comes first, then the role's.

/** Each curated skill's kind of work. */
export const SKILL_KINDS: Readonly<Record<string, string>> = Object.freeze({
  "article-writing": "article",
  "bug-report": "code",
  "changelog-post": "post",
  "community-post": "post",
  "competitor-snapshot": "memo",
  "faq-entry": "page",
  "interview-summary": "memo",
  "landing-copy": "page",
  "launch-checklist": "memo",
  "meeting-notes": "memo",
  "page-audit": "memo",
  "pr-description": "code",
  "pr-plan": "code",
  "review-pr": "code",
  "seo-brief": "memo",
  "support-reply": "email",
  "test-first": "code",
  "weekly-review": "memo",
  "writing-rules": "article",
});

/** Each role's kind of work, for a task whose brief names no skill in the table. */
export const ROLE_KINDS: Readonly<Record<RoleId, string>> = Object.freeze({
  builder: "code",
  "reviewer-qa": "code",
  "growth-seo": "page",
  "content-writer": "article",
  support: "email",
  "launch-community": "post",
  research: "memo",
  "ops-light": "memo",
});

/** The kind a role outside the catalog gets. */
const FALLBACK_KIND = "article";

/** Every kind `resolveKind` can give: a `quality.md` line for any other scope reaches no brief. */
export const KNOWN_KINDS: readonly string[] = Object.freeze([
  ...new Set([...Object.values(SKILL_KINDS), ...Object.values(ROLE_KINDS), FALLBACK_KIND]),
]);

/** The task's kind of work: the skill's, then the role's, then article. */
export function resolveKind(input: { skill?: string; role: string }): string {
  if (input.skill !== undefined && Object.hasOwn(SKILL_KINDS, input.skill)) {
    const kind = SKILL_KINDS[input.skill];
    if (kind !== undefined) return kind;
  }
  if (Object.hasOwn(ROLE_KINDS, input.role)) {
    const kind = ROLE_KINDS[input.role as RoleId];
    if (kind !== undefined) return kind;
  }
  return FALLBACK_KIND;
}

// A run's done-when (decision 744; rc Task 13): until plan items carry their own lines, a task's
// done-when comes from the skill its brief names. Each line is the length its SKILL.md already
// sets ("Keep the answer under 450 words"), so the table adds no rule of its own; a test holds
// each line to its SKILL.md. Article-writing sets a length only when the brief gives none, and
// the setup skills run in the founder's own tool, so they have no line.

/** Each curated skill's default done-when lines. */
export const SKILL_DONE_WHEN: Readonly<Record<string, readonly string[]>> = Object.freeze({
  "bug-report": ["Under 350 words"],
  "changelog-post": ["Under 250 words"],
  "community-post": ["Under 450 words"],
  "competitor-snapshot": ["Under 400 words"],
  "faq-entry": ["Under 250 words"],
  "interview-summary": ["Under 400 words"],
  "landing-copy": ["Under 350 words"],
  "launch-checklist": ["Under 500 words"],
  "meeting-notes": ["Under 400 words"],
  "page-audit": ["Under 450 words"],
  "pr-description": ["Under 350 words"],
  "pr-plan": ["Under 450 words"],
  "review-pr": ["Under 450 words"],
  "seo-brief": ["Under 500 words"],
  "support-reply": ["Under 300 words"],
  "test-first": ["Under 550 words"],
  "weekly-review": ["Under 350 words"],
});

/** The skill a brief names: the agent's first skill with a row in the mode table, or null. */
export function namedSkill(skills: readonly string[]): string | null {
  return skills.find((name) => Object.hasOwn(SKILL_MODES, name)) ?? null;
}

/** A run's done-when lines: the plan item's own when it has any, else the named skill's. */
export function doneWhenFor(
  itemLines: readonly string[] | undefined,
  skill: string | null,
): string[] {
  if (itemLines !== undefined && itemLines.length > 0) return [...itemLines];
  if (skill === null || !Object.hasOwn(SKILL_DONE_WHEN, skill)) return [];
  return [...(SKILL_DONE_WHEN[skill] ?? [])];
}
