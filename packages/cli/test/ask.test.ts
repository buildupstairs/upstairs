import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { askOn } from "../src/ask.ts";

// The question before a founder's yes in the terminal: what is typed comes back, and an input
// that ends (Ctrl-D, a closed terminal) is an empty answer, never a command that hangs.

describe("askOn", () => {
  it("prints the question and gives the line that was typed", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const answer = askOn(input, output)("Confirm D5? [y/N] ");
    input.write("yes\n");
    expect(await answer).toBe("yes");
    expect(String(output.read())).toContain("Confirm D5? [y/N] ");
  });

  it("gives an empty answer when the input ends", async () => {
    const input = new PassThrough();
    const answer = askOn(input, new PassThrough())("Confirm D5? [y/N] ");
    input.end();
    expect(await answer).toBe("");
  });
});
