import { describe, expect, it } from "vitest";
import { oneLine } from "../src/text.ts";

describe("oneLine", () => {
  it("drops whitespace runs, C0 and C1 controls and the bidi controls", () => {
    expect(oneLine("  Juno\n\tthe\u001b[31m one\u009b \u202e\u2066x\u2069  ")).toBe(
      "Juno the [31m one x",
    );
  });

  it("removes the zero-width characters and the directional marks U+200B to U+200F", () => {
    for (const char of ["\u200b", "\u200c", "\u200d", "\u200e", "\u200f"]) {
      const code = char.codePointAt(0)?.toString(16);
      // Removed, not turned into a space, so a hidden mark cannot split a name.
      expect(oneLine(`Ju${char}no`), code).toBe("Juno");
      expect(oneLine(`${char}Juno${char}`), code).toBe("Juno");
      expect(oneLine(`Juno ${char} the${char}\n${char}writer`), code).toBe("Juno the writer");
    }
  });

  it("keeps other text as it is", () => {
    expect(oneLine("Zürich · €10 a month")).toBe("Zürich · €10 a month");
  });
});
