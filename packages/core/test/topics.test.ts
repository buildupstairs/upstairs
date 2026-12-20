import { describe, expect, it } from "vitest";
import {
  COMPANY_TOPICS,
  lineScope,
  topicLineFacts,
  topicLineIssues,
  topicPath,
} from "../src/topics.ts";

describe("COMPANY_TOPICS", () => {
  it("holds the five company topics of C3 1.1, in order", () => {
    expect(COMPANY_TOPICS).toEqual([
      "brand-voice",
      "brand-avoid",
      "brand-visual",
      "quality",
      "lessons",
    ]);
  });

  it("maps a topic to its memory file", () => {
    expect(topicPath("lessons")).toBe("memory/lessons.md");
  });
});

describe("lineScope", () => {
  it("reads a kind of work before the colon", () => {
    expect(lineScope("Article: under 1,200 words")).toEqual({ kind: "named", name: "article" });
  });

  it("reads All in any case", () => {
    expect(lineScope("All: one call to action")).toEqual({ kind: "all" });
    expect(lineScope("ALL:x")).toEqual({ kind: "all" });
  });

  it("reads an agent slug", () => {
    expect(lineScope("wren: never open with a question")).toEqual({ kind: "named", name: "wren" });
  });

  it("finds no prefix in a line without a colon, an empty prefix or a sentence before the colon", () => {
    expect(lineScope("no prefix here")).toEqual({ kind: "none" });
    expect(lineScope(": text")).toEqual({ kind: "none" });
    expect(
      lineScope("We decided after a long talk with the first three studios: no discounts"),
    ).toEqual({ kind: "none" });
  });

  it("finds no prefix before a dash, so a line with a dash is not read as scoped", () => {
    expect(lineScope("Article – under 1,200 words")).toEqual({ kind: "none" });
  });
});

describe("topicLineIssues", () => {
  const agents = ["wren", "juno"];

  it("names a quality line without a kind of work", () => {
    const facts =
      "- Article: under 1,200 words (founder, 2026-12-01, web)\n- under 800 words (founder, 2026-12-01, web)\n";
    expect(topicLineIssues("quality", facts, agents)).toEqual(["under 800 words"]);
  });

  it("names a quality line whose scope is no kind of work, when the kinds are given (Reviewer M3)", () => {
    const kinds = ["article", "page", "email", "memo", "code", "post"];
    const facts =
      "- Alle: Sie statt du (founder, 2026-12-01, web)\n- Artikel: under 1,200 words\n- Article: under 1,200 words\n- All: one call to action\n- EMAIL: no emoji\n";
    expect(topicLineIssues("quality", facts, agents, kinds)).toEqual([
      "Alle: Sie statt du",
      "Artikel: under 1,200 words",
    ]);
    // Without the kinds, any named scope passes, as before.
    expect(topicLineIssues("quality", facts, agents)).toEqual([]);
    // The kinds touch `quality` only: a lessons line is read against the agents.
    expect(
      topicLineIssues("lessons", "- article: be brief\n- wren: be brief\n", agents, kinds),
    ).toEqual(["article: be brief"]);
  });

  it("names a lessons line whose prefix is no agent of the team", () => {
    const facts =
      "- wren: keep it short (founder, 2026-12-01, cli)\n- All: no emoji (founder, 2026-12-01, cli)\n- sage: be brief (founder, 2026-12-01, cli)\n";
    expect(topicLineIssues("lessons", facts, agents)).toEqual(["sage: be brief"]);
  });

  it("reads an agent slug in lessons without regard to case", () => {
    expect(topicLineIssues("lessons", "- Wren: keep it short\n", agents)).toEqual([]);
  });

  it("checks no prefix in the brand topics, and skips blank lines and headings", () => {
    expect(topicLineIssues("brand-voice", "- warm and direct\n", agents)).toEqual([]);
    expect(topicLineIssues("quality", "\n# Old heading\n\n", agents)).toEqual([]);
  });
});

describe("topicLineFacts", () => {
  it("gives each line topicLineIssues names with its origin, so doctor can tell a founder line (decision 761)", () => {
    const facts =
      "- Reply: first sentence (founder, 2026-11-16, interview)\n- Reply: short (ai, 2026-11-16, run)\n- Reply: no emoji\n- Email: no emoji (founder, 2026-11-16, web)\n";
    const kinds = ["email"];
    expect(topicLineFacts("quality", facts, ["wren"], kinds)).toEqual([
      { text: "Reply: first sentence", origin: "founder", date: "2026-11-16" },
      { text: "Reply: short", origin: "ai", date: "2026-11-16" },
      { text: "Reply: no emoji", origin: "unknown" },
    ]);
    expect(topicLineIssues("quality", facts, ["wren"], kinds)).toEqual(
      topicLineFacts("quality", facts, ["wren"], kinds).map((fact) => fact.text),
    );
  });
});
