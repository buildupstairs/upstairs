import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  MODE_MAX_TURNS,
  MODE_TIER,
  MODES,
  RUN_MAX_TURNS,
  RUN_REVISE_MAX_TURNS,
} from "@upstairs/core";
import {
  ROLE_KINDS,
  ROLE_MODES,
  SKILL_DONE_WHEN,
  KNOWN_KINDS,
  SKILL_KINDS,
  SKILL_MODES,
  doneWhenFor,
  namedSkill,
  resolveKind,
  resolveMode,
} from "../src/modes.ts";
import { ROLES } from "../src/roles.ts";

/** The setup skills run in the founder's own tool, never as a cloud task, so they have no mode. */
const SETUP_SKILLS = ["upstairs-interview", "upstairs-team-builder"];

function curatedSkills(): string[] {
  const root = join(import.meta.dirname, "../../skills");
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !["node_modules", "test"].includes(entry.name))
    .map((entry) => entry.name)
    .filter((name) => !SETUP_SKILLS.includes(name))
    .sort();
}

describe("the mode table (C3 2.3, WM-1)", () => {
  it("gives every curated skill a default mode, and lists no skill that does not exist", () => {
    expect(Object.keys(SKILL_MODES).sort()).toEqual(curatedSkills());
  });

  it("gives every role a default mode, and lists no other role", () => {
    expect(Object.keys(ROLE_MODES).sort()).toEqual(ROLES.map((role) => role.id).sort());
  });

  it("uses only the three modes", () => {
    for (const mode of [...Object.values(SKILL_MODES), ...Object.values(ROLE_MODES)])
      expect(MODES).toContain(mode);
  });

  it("follows C3 2.1's examples", () => {
    expect(SKILL_MODES["support-reply"]).toBe("quick");
    expect(SKILL_MODES["faq-entry"]).toBe("quick");
    expect(SKILL_MODES["changelog-post"]).toBe("quick");
    expect(SKILL_MODES["meeting-notes"]).toBe("quick");
    expect(SKILL_MODES["community-post"]).toBe("quick");
    expect(SKILL_MODES["article-writing"]).toBe("standard");
    expect(SKILL_MODES["seo-brief"]).toBe("standard");
    expect(SKILL_MODES["page-audit"]).toBe("standard");
  });
});

describe("resolveMode (WM-2)", () => {
  it("takes the plan item's mode first", () => {
    expect(resolveMode({ itemMode: "flagship", skill: "support-reply", role: "support" })).toEqual({
      mode: "flagship",
      from: "plan item",
    });
  });

  it("takes the skill's default when the item has none", () => {
    expect(resolveMode({ skill: "support-reply", role: "content-writer" })).toEqual({
      mode: "quick",
      from: "skill",
    });
  });

  it("takes the role's default when there is no skill, or the skill is not in the table", () => {
    expect(resolveMode({ role: "support" })).toEqual({ mode: "quick", from: "role" });
    expect(resolveMode({ skill: "an-imported-skill", role: "research" })).toEqual({
      mode: "standard",
      from: "role",
    });
  });

  it("falls back to standard for a role not in the catalog", () => {
    expect(resolveMode({ role: "custom-role" })).toEqual({ mode: "standard", from: "role" });
  });
});

describe("turn limits and tiers per mode (WM-4, WM-5)", () => {
  it("gives Quick 8 turns and Standard and Flagship today's run limit", () => {
    expect(MODE_MAX_TURNS).toEqual({ quick: 8, standard: RUN_MAX_TURNS, flagship: RUN_MAX_TURNS });
    expect(RUN_MAX_TURNS).toBe(12);
  });

  it("gives a revise run 6 turns, fewer than any mode", () => {
    expect(RUN_REVISE_MAX_TURNS).toBe(6);
    for (const mode of MODES) expect(RUN_REVISE_MAX_TURNS).toBeLessThan(MODE_MAX_TURNS[mode]);
  });

  it("runs every mode on the cheap tier under option A (decision 592)", () => {
    expect(MODE_TIER).toEqual({ quick: "cheap", standard: "cheap", flagship: "cheap" });
  });
});

describe("the kind of work per skill and role (C3 1.8 item 4, 3.2; rc Task 5)", () => {
  it("gives every curated skill a kind, and lists no skill that does not exist", () => {
    expect(Object.keys(SKILL_KINDS).sort()).toEqual(curatedSkills());
  });

  it("gives every role a kind, and lists no other role", () => {
    expect(Object.keys(ROLE_KINDS).sort()).toEqual(ROLES.map((role) => role.id).sort());
  });

  it("uses one lower-case word per kind, as quality.md's prefixes are matched", () => {
    for (const kind of [...Object.values(SKILL_KINDS), ...Object.values(ROLE_KINDS)])
      expect(kind).toMatch(/^[a-z]+$/);
  });

  it("follows C3 3.2's kinds for the skills that name one", () => {
    expect(SKILL_KINDS["article-writing"]).toBe("article");
    expect(SKILL_KINDS["landing-copy"]).toBe("page");
    expect(SKILL_KINDS["support-reply"]).toBe("email");
    expect(SKILL_KINDS["review-pr"]).toBe("code");
  });

  it("takes the skill's kind first, then the role's, then article", () => {
    expect(resolveKind({ skill: "landing-copy", role: "builder" })).toBe("page");
    expect(resolveKind({ skill: "an-imported-skill", role: "builder" })).toBe("code");
    expect(resolveKind({ role: "support" })).toBe("email");
    expect(resolveKind({ role: "custom-role" })).toBe("article");
  });

  it("lists every kind resolveKind can give, and no other (Reviewer M3, for doctor)", () => {
    expect([...KNOWN_KINDS].sort()).toEqual(["article", "code", "email", "memo", "page", "post"]);
    for (const skill of Object.keys(SKILL_KINDS))
      expect(KNOWN_KINDS).toContain(resolveKind({ skill, role: "x" }));
    for (const role of Object.keys(ROLE_KINDS))
      expect(KNOWN_KINDS).toContain(resolveKind({ role }));
    expect(KNOWN_KINDS).toContain(resolveKind({ role: "custom-role" }));
  });
});

describe("a run's done-when from its skill (decision 744, rc Task 13)", () => {
  const skillText = (name: string): string =>
    readFileSync(join(import.meta.dirname, "../../skills", name, "SKILL.md"), "utf8");
  const LENGTH = /\bKeep (?:the |it |the whole )?[a-z ]*?under ([0-9,]+) words\b/i;

  it("gives every curated skill whose SKILL.md sets a length that length, and no other line", () => {
    for (const name of curatedSkills()) {
      const m = LENGTH.exec(skillText(name));
      if (m === null) expect(SKILL_DONE_WHEN[name], name).toBeUndefined();
      else expect(SKILL_DONE_WHEN[name], name).toEqual([`Under ${m[1] as string} words`]);
    }
  });

  it("lists no skill that does not exist", () => {
    for (const name of Object.keys(SKILL_DONE_WHEN)) expect(curatedSkills()).toContain(name);
  });

  it("names the agent's first skill with a mode, as the brief does", () => {
    expect(namedSkill(["writing-rules", "landing-copy"])).toBe("writing-rules");
    expect(namedSkill(["an-imported-skill", "community-post"])).toBe("community-post");
    expect(namedSkill(["an-imported-skill"])).toBeNull();
    expect(namedSkill([])).toBeNull();
  });

  it("takes the plan item's own lines first, then the skill's, then none", () => {
    expect(doneWhenFor(["Three sections"], "landing-copy")).toEqual(["Three sections"]);
    expect(doneWhenFor([], "landing-copy")).toEqual(["Under 350 words"]);
    expect(doneWhenFor(undefined, "community-post")).toEqual(["Under 450 words"]);
    expect(doneWhenFor(undefined, "article-writing")).toEqual([]);
    expect(doneWhenFor(undefined, null)).toEqual([]);
    expect(doneWhenFor(undefined, "an-imported-skill")).toEqual([]);
  });
});
