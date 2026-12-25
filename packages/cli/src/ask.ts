import { createInterface } from "node:readline";
import type { Io } from "./io.ts";

/**
 * Asks on a terminal and gives what the founder typed. Ctrl-C, Ctrl-D and an input that ends
 * give an empty answer, which every question here takes as a no.
 */
export function askOn(
  input: NodeJS.ReadableStream,
  output: NodeJS.WritableStream,
): (question: string) => Promise<string> {
  return (question) =>
    new Promise((resolve) => {
      const lines = createInterface({ input, output });
      lines.once("close", () => resolve(""));
      lines.question(question, (answer) => {
        resolve(answer);
        lines.close();
      });
    });
}

/** Whether the founder said yes: "y" or "yes". Anything else, an empty line too, is a no. */
export async function saysYes(io: Io, question: string): Promise<boolean> {
  return /^\s*y(es)?\s*$/i.test(await io.ask(question));
}
