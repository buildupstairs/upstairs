import { describe, expect, it } from "vitest";
import { cardOptions } from "../src/index.ts";

// Call 237's rule, as private.card_options holds it in the database
// (20261112100100_company_files.sql): `upstairs desk choose` and the Desk read the same options.

const decision = (text: string) => ({ kind: "decision" as const, text });

describe("cardOptions", () => {
  it("reads the lines after Options:, split at their first colon and space", () => {
    const text = [
      "Search console or the repo first?",
      "",
      "Options:",
      "1. Search console: we see the queries first.",
      "2. The repo: we ship faster. Then: more.",
    ].join("\n");
    expect(cardOptions(decision(text))).toEqual([
      {
        n: 1,
        line: "Search console: we see the queries first.",
        label: "Search console",
        effect: "we see the queries first.",
      },
      {
        n: 2,
        line: "The repo: we ship faster. Then: more.",
        label: "The repo",
        effect: "we ship faster. Then: more.",
      },
    ]);
  });

  it("takes three options, the last Options: block, and stops at a blank line", () => {
    const text = [
      "Options:",
      "1. Old: one",
      "2. Old: two",
      "",
      "Options:",
      "1. A: one",
      "2. B: two",
      "3. C: three",
      "",
      "Context after the block.",
    ].join("\n");
    expect(cardOptions(decision(text))?.map((o) => o.label)).toEqual(["A", "B", "C"]);
  });

  it("reads only the text before the first result or blocked block", () => {
    const before = "Options:\n1. A: one\n2. B: two";
    expect(cardOptions(decision(`${before}\n\n### Result, 2026-11-10, x\n\nDone.`))).toHaveLength(
      2,
    );
    const after = "Why?\n\n### Blocked, 2026-11-10, x\n\nOptions:\n1. A: one\n2. B: two";
    expect(cardOptions(decision(after))).toBeNull();
  });

  it("gives null for anything else", () => {
    const cases = [
      "No options here.",
      "Options:\n1. A: one",
      "Options:\n1. A: one\n2. B: two\n3. C: three\n4. D: four",
      "Options:\n1. A: one\n3. B: two",
      "Options:\n1. A: one\n2. no colon",
      "Options:\n1. : empty label\n2. B: two",
      "Options:\n1. A: \n2. B: two",
      "Options:\n1.A: one\n2. B: two",
      " Options:\n1. A: one\n2. B: two",
    ];
    for (const text of cases) expect(cardOptions(decision(text)), text).toBeNull();
    expect(cardOptions({ kind: "review", text: "Options:\n1. A: one\n2. B: two" })).toBeNull();
  });
});
