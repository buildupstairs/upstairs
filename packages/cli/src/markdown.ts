// Line by line Markdown reading for the files upstairs edits next to the
// founder's text (AGENTS.md, CLAUDE.md): which lines are inside a fenced code
// block, so an example the founder quotes is never taken for a real line.

/** A fence opener: up to three spaces, then three or more backticks or tildes. */
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;

/** One line of a text: its offset, and the line without its `\n` and a trailing `\r`. */
export type Line = { start: number; line: string };

/**
 * The lines of `text` from offset `from` on, as `text.slice(from).split("\n")`
 * gives them, with the offset in `text` each starts at. Walks the text
 * without building an array of every line, so a very large file costs no
 * more than its own string.
 */
export function* eachLine(text: string, from = 0): Generator<Line> {
  let start = from;
  for (;;) {
    const end = text.indexOf("\n", start);
    const raw = end === -1 ? text.slice(start) : text.slice(start, end);
    yield { start, line: raw.endsWith("\r") ? raw.slice(0, -1) : raw };
    if (end === -1) return;
    start = end + 1;
  }
}

/** Tracks the fenced code blocks while the lines of a text are read in order. */
export class Fences {
  private fence: string | undefined;

  /** The fence that is still open after the lines read so far, if any. */
  get open(): string | undefined {
    return this.fence;
  }

  /**
   * Reads the next line. True when the line is outside every fenced code
   * block and is not a fence line itself.
   */
  outside(line: string): boolean {
    const fence = this.fence;
    if (fence !== undefined) {
      const close = FENCE_CLOSE.exec(line)?.[1];
      if (close !== undefined && close[0] === fence[0] && close.length >= fence.length) {
        this.fence = undefined;
      }
      return false;
    }
    const open = FENCE_OPEN.exec(line);
    const run = open?.[1];
    // A backtick fence's info string may not hold a backtick (CommonMark).
    if (run !== undefined && !(run[0] === "`" && (open?.[2] ?? "").includes("`"))) {
      this.fence = run;
      return false;
    }
    return true;
  }
}
