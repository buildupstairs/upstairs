import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { askListOn, askOn, askOrStopOn, noneLeft } from "../src/ask.ts";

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

describe("askOrStopOn", () => {
  it("tells an empty line from an input that ends", async () => {
    const typed = new PassThrough();
    const empty = askOrStopOn(typed, new PassThrough())("Quarter goal: ");
    typed.write("\n");
    expect(await empty).toBe("");

    const ended = new PassThrough();
    const stopped = askOrStopOn(ended, new PassThrough())("Quarter goal: ");
    ended.end();
    expect(await stopped).toBeUndefined();
  });

  it("stops at Ctrl-C on a terminal", async () => {
    const input = Object.assign(new PassThrough(), { isTTY: true, setRawMode: () => input });
    const output = Object.assign(new PassThrough(), { isTTY: true, columns: 80 });
    const stopped = askOrStopOn(input, output)("Quarter goal: ");
    input.write("half a li\u0003");
    expect(await stopped).toBeUndefined();
  });
});

describe("askListOn", () => {
  it("takes one entry per line, a paste of several too, until an empty line", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const list = askListOn(input, output)("New priorities:");
    input.write("Ship the import\nCall five users\n");
    // An empty line inside a paste does not end the list, so no line of it is lost.
    input.write("Write the post\n  \nFix the form\n");
    await new Promise((resolve) => setTimeout(resolve, 20));
    input.write("\n");
    expect(await list).toEqual([
      "Ship the import",
      "Call five users",
      "Write the post",
      "Fix the form",
    ]);
    expect(String(output.read())).toContain("New priorities:\n> ");
  });

  it("takes a paste on a terminal, and stops at Ctrl-C with nothing", async () => {
    const terminal = (): PassThrough => {
      const input: PassThrough = Object.assign(new PassThrough(), {
        isTTY: true,
        setRawMode: () => input,
      });
      return input;
    };
    const screen = (): PassThrough =>
      Object.assign(new PassThrough(), { isTTY: true, columns: 80 });
    const pasted = terminal();
    const list = askListOn(pasted, screen())("New priorities:");
    pasted.write("One\rTwo\r\r");
    expect(await list).toEqual(["One", "Two"]);

    const input = terminal();
    const stopped = askListOn(input, screen())("New priorities:");
    input.write("One\r\u0003");
    expect(await stopped).toBeUndefined();
  });
});

describe("a paste at the question before a list", () => {
  const terminal = (): PassThrough => {
    const input: PassThrough = Object.assign(new PassThrough(), {
      isTTY: true,
      setRawMode: () => input,
    });
    return input;
  };

  it("answers with its first line, and the list takes the others, the unfinished one too", async () => {
    const input = terminal();
    const output = Object.assign(new PassThrough(), { isTTY: true, columns: 80 });
    const left = noneLeft();
    const goal = askOrStopOn(input, output, left)("Quarter goal: ");
    input.write("30 customers\rShip the import\r\rCall five us");
    expect(await goal).toBe("30 customers");
    output.read();
    const list = askListOn(input, output, left)("New priorities:");
    input.write("ers\r");
    await new Promise((resolve) => setTimeout(resolve, 20));
    input.write("\r");
    expect(await list).toEqual(["Ship the import", "Call five users"]);
    // The founder sees the line the list took over.
    expect(String(output.read())).toContain("> Ship the import");
  });

  it("answers no later question with them", async () => {
    const input = terminal();
    const left = noneLeft();
    const first = askOrStopOn(input, new PassThrough(), left)("Put I1 in? ");
    input.write("y\ry\r");
    expect(await first).toBe("y");
    const second = askOrStopOn(input, new PassThrough(), left)("Start? ");
    input.write("n\r");
    expect(await second).toBe("n");
    const list = askListOn(input, new PassThrough(), left)("New priorities:");
    input.write("\r");
    expect(await list).toEqual([]);
  });
});
