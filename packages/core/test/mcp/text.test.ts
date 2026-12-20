import { describe, expect, it } from "vitest";
import { blockText, lineText, matchScore, normaliseText, words } from "../../src/mcp/index.ts";

describe("normaliseText", () => {
  it("keeps letters, numbers and currency signs", () => {
    expect(normaliseText("Price: €39!")).toBe("price €39");
  });

  it("makes texts that differ only in case, spacing or punctuation equal", () => {
    expect(normaliseText("  A rate calculator, for studios. ")).toBe(
      normaliseText("a rate   calculator for Studios"),
    );
  });
});

describe("words", () => {
  it("drops stop words and one-letter words", () => {
    expect(words("What is the price of a Lumen plan?")).toEqual(["price", "lumen", "plan"]);
  });

  it("splits dotted and hyphenated topics", () => {
    expect(words("open-questions")).toEqual(["open", "questions"]);
  });
});

describe("matchScore", () => {
  const fact = { kind: "fact", topic: "pricing", text: "x" };

  it("scores a hit on the topic 2", () => {
    expect(matchScore("price", fact)).toBe(2);
  });

  it("scores a hit on the kind 3 and in the text 1", () => {
    expect(matchScore("decisions", { kind: "decision", topic: "", text: "x" })).toBe(3);
    expect(matchScore("studios", { kind: "fact", topic: "", text: "Twelve studios pay." })).toBe(1);
  });

  it("counts each word of the query once, at its best place", () => {
    const item = { kind: "fact", topic: "pricing", text: "The price is €49 for studios." };
    expect(matchScore("price studios", item)).toBe(3);
  });

  it("matches on the first four letters, and short words only whole", () => {
    expect(matchScore("customer", { kind: "fact", topic: "customers", text: "" })).toBe(2);
    expect(matchScore("ai", { kind: "fact", topic: "air", text: "" })).toBe(0);
  });

  it("gives 0 for no match", () => {
    expect(matchScore("zebra", fact)).toBe(0);
  });
});

describe("blockText", () => {
  it("cleans a block for a file", () => {
    expect(blockText("## Title\r\nBody\u0007")).toBe("### Title\nBody");
  });

  it("turns every line that starts with ## into ###", () => {
    expect(blockText("Intro\n## Section\n### Kept\n##Kept")).toBe(
      "Intro\n### Section\n### Kept\n##Kept",
    );
  });

  it("keeps tabs and newlines and removes the other control characters", () => {
    expect(blockText("a\tb\n\u001b[1mc\u0000\u007f\u009b")).toBe("a\tb\n[1mc");
  });

  it("removes trailing whitespace from each line and from the end", () => {
    expect(blockText("One  \nTwo\t\n\n  Three \n\n")).toBe("One\nTwo\n\n  Three");
  });

  it("removes a control character before it checks for ##", () => {
    expect(blockText("\u0007## Hidden")).toBe("### Hidden");
  });
});

describe("lineText", () => {
  it("makes one clean line", () => {
    expect(lineText("  **Big**\n news ")).toBe("Big news");
  });

  it("turns every run of whitespace into one space", () => {
    expect(lineText("a\t\tb\r\nc  d")).toBe("a b c d");
  });

  it("removes control characters", () => {
    expect(lineText("\u001b[31mred\u0007 text\u0085")).toBe("[31mred text");
  });

  it("leaves no ** behind after it removes controls", () => {
    expect(lineText("*\u0007*bold*\u0000*")).toBe("bold");
  });
});
