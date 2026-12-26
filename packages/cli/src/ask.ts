import { createInterface } from "node:readline";
import type { Io } from "./io.ts";

/** Lines typed or pasted behind the answer to a question, for the list that comes next. */
export type Left = { lines: string[]; unfinished: string };
export const noneLeft = (): Left => ({ lines: [], unfinished: "" });

/** Hands over what is left and keeps nothing. */
function takeLeft(left: Left): Left {
  const taken = { ...left };
  Object.assign(left, noneLeft());
  return taken;
}

/**
 * Asks on a terminal and gives what the founder typed, an empty line as `""`. Ctrl-C, Ctrl-D and
 * an input that ends give `undefined`, so a command with several questions can stop at once. The
 * first line of a paste is the answer; its other lines go to `left`, which only a list takes, so
 * they never answer a yes-or-no question.
 */
export function askOrStopOn(
  input: NodeJS.ReadableStream,
  output: NodeJS.WritableStream,
  left: Left = noneLeft(),
): (question: string) => Promise<string | undefined> {
  return (question) =>
    new Promise((resolve) => {
      takeLeft(left);
      const lines = createInterface({ input, output });
      let answer: string | undefined;
      lines.once("close", () => {
        // Without an answer the cursor still stands behind the question.
        if (answer === undefined) output.write("\n");
        resolve(answer);
      });
      lines.on("line", (line) => {
        if (answer !== undefined) {
          left.lines.push(line);
          return;
        }
        answer = line;
        // The other lines of a paste come in the same turn of the event loop.
        setImmediate(() => {
          left.unfinished = lines.line;
          lines.close();
        });
      });
      lines.setPrompt(question);
      lines.prompt();
    });
}

/** As askOrStopOn, with an empty answer for a stop, which every yes-or-no question takes as a no. */
export function askOn(
  input: NodeJS.ReadableStream,
  output: NodeJS.WritableStream,
): (question: string) => Promise<string> {
  const ask = askOrStopOn(input, output);
  return async (question) => (await ask(question)) ?? "";
}

/**
 * Asks for a list on a terminal, one entry per line, trimmed, until an empty line; `undefined`
 * when the founder stops. It begins with what the question before it left over, and an empty line
 * inside a paste does not end it, so no pasted line is lost.
 */
export function askListOn(
  input: NodeJS.ReadableStream,
  output: NodeJS.WritableStream,
  left: Left = noneLeft(),
): (question: string) => Promise<string[] | undefined> {
  return (question) =>
    new Promise((resolve) => {
      const before = takeLeft(left);
      const entries = before.lines.map((line) => line.trim()).filter((line) => line !== "");
      const lines = createInterface({ input, output, prompt: "> " });
      let ended = false;
      let ending: NodeJS.Immediate | undefined;
      lines.once("close", () => {
        clearImmediate(ending);
        if (!ended) output.write("\n");
        resolve(ended ? entries : undefined);
      });
      lines.on("line", (line) => {
        clearImmediate(ending);
        const entry = line.trim();
        if (entry !== "") entries.push(entry);
        else {
          ending = setImmediate(() => {
            // The paste goes on in a line without its Enter.
            if (lines.line !== "") return;
            ended = true;
            lines.close();
          });
        }
        lines.prompt();
      });
      output.write(`${question}\n`);
      for (const entry of entries) output.write(`> ${entry}\n`);
      lines.prompt();
      if (before.unfinished !== "") lines.write(before.unfinished);
    });
}

/** Whether an answer is a yes: "y" or "yes". Anything else, an empty line too, is a no. */
export function isYes(answer: string): boolean {
  return /^\s*y(es)?\s*$/i.test(answer);
}

/** Whether the founder said yes. */
export async function saysYes(io: Io, question: string): Promise<boolean> {
  return isYes(await io.ask(question));
}
