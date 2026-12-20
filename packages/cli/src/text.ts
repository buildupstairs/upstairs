// The zero-width characters and directional marks (U+200B to U+200F): removed,
// so a hidden mark can neither split a name nor make it look like another one.
const INVISIBLE = /[\u200b-\u200f]/gu;
// Whitespace, C0 and C1 controls (ESC, the CSI byte U+009B) and the bidi
// embedding, override and isolate controls: what could start a new line,
// recolour the terminal or make a name read in another order.
const NOT_ON_ONE_LINE = /[\s\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]+/gu;

/**
 * Text from a file on one line, safe to print or to write into a generated
 * line: the zero-width characters are removed, then every run of whitespace
 * and control characters becomes one space, and the ends are trimmed.
 */
export function oneLine(text: string): string {
  return text.replace(INVISIBLE, "").replace(NOT_ON_ONE_LINE, " ").trim();
}
