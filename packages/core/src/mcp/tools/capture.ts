import { z } from "zod";
import { isBookkeeping, isConfirmed, type Decision } from "../../decisions.ts";
import { isSlug } from "../../document.ts";
import type { MemoryFile } from "../../memory.ts";
import { defineTool, type ReadyState, type ToolContext } from "../frame.ts";
import { fill } from "../messages.ts";
import { blockText, lineText, normaliseText } from "../text.ts";
import { MESSAGES } from "../texts.ts";
import { factLine, line, readFact, text, writtenSource } from "./shared.ts";

/** Where an assumption of the assistant goes, whatever topic the call names (call 195). */
const OPEN_QUESTIONS = "open-questions";
/** The shortest text capture keeps, after cleaning too. */
const MIN_TEXT = 3;

type Kind = "decision" | "fact";
type Origin = "founder" | "ai" | "data";

/** The memory file a fact goes to: open-questions for an assumption, else the call's topic. */
function topicOf(sent: { origin: Origin; topic?: string }): string | undefined {
  return sent.origin === "ai" ? OPEN_QUESTIONS : sent.topic;
}

/** The text as capture writes it: a decision as a block, a fact as one line (call 195). */
function cleaned(sent: { kind: Kind; text: string }): string {
  return sent.kind === "decision" ? blockText(sent.text) : lineText(sent.text);
}

const input = z
  .object({
    kind: z.enum(["decision", "fact"]),
    text: text(MIN_TEXT, 600),
    origin: z.enum(["founder", "ai", "data"]),
    source: line(1, 120).optional(),
    quote: text(1, 300).optional(),
    // Checked as a slug below, and only where it names the file: a decision
    // and an assumption ignore it.
    topic: z.string().max(60).optional(),
  })
  .superRefine((sent, ctx) => {
    // Cleaning can drop characters, so the text is checked again after it.
    if (sent.text.length >= MIN_TEXT && cleaned(sent).length < MIN_TEXT) {
      ctx.addIssue({
        code: "too_small",
        origin: "string",
        minimum: MIN_TEXT,
        inclusive: true,
        input: sent.text,
        path: ["text"],
      });
    }
    if (sent.kind === "decision") {
      // Principle 4: a decision is stored only when the founder made it.
      if (sent.origin !== "founder") {
        ctx.addIssue({
          code: "custom",
          path: ["origin"],
          message: MESSAGES.CAPTURE_NOT_FOUNDER_MESSAGE,
          params: { fix: MESSAGES.CAPTURE_NOT_FOUNDER_FIX },
        });
      }
      return;
    }
    // The topic becomes a file name, so it must be a slug before the store sees it.
    const topic = topicOf(sent);
    if (topic === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["topic"],
        message: fill(MESSAGES.INPUT_MISSING_MESSAGE, { path: "topic" }),
      });
    } else if (!isSlug(topic)) {
      ctx.addIssue({ code: "custom", path: ["topic"], message: MESSAGES.SLUG_PROBLEM });
    }
  });

type Sent = z.output<typeof input>;
type Saved = { saved: string; duplicate: boolean; message: string };

/**
 * A decision's own words: its text without the `> <quote>` line that capture
 * adds after it. Both sides of the duplicate check drop it, so a text that
 * ends in such a line is found again too.
 */
function withoutQuote(text: string): string {
  return text.replace(/\n\n> [^\n]*$/, "");
}

/**
 * What a decision or a fact sent again is compared with (decisions 213 and
 * 226): the newest entry and every entry dated today, the founder's local
 * date. `newestFirst` lists the entries newest first; an entry without a
 * date counts only when it is the newest. The same words as an older entry
 * are saved again: something may have come after it, and the founder's
 * newest word must apply.
 */
function repeatCandidates<T extends { date?: string }>(
  newestFirst: readonly T[],
  today: string,
): T[] {
  return newestFirst.filter((entry, index) => index === 0 || entry.date === today);
}

/**
 * Saves a founder decision as reported: it waits for the founder's yes, and a
 * confirmed decision beats it until then (decision 791), so capture writes no
 * conflict card. A decision that says the same (`normaliseText`, the quote left
 * out) as the newest confirmed one or as one of its `repeatCandidates` is that
 * decision and is not written again; of two such decisions the confirmed one is
 * named, else the newer. This catches the end-of-chat save of decisions captured
 * earlier in the chat, and a confirmed decision said again after a contrary report.
 */
async function saveDecision(
  sent: Sent,
  source: string,
  ctx: ToolContext,
  state: ReadyState<"decisions">,
): Promise<Saved> {
  const today = ctx.today();
  const words = blockText(sent.text);
  const key = normaliseText(withoutQuote(words));
  const newestFirst = [...state.decisions].reverse();
  // The founder's bookkeeping on the team and the skills is no word on anything else.
  const applies = newestFirst.find((d) => isConfirmed(d) && !isBookkeeping(d));
  const candidates: Decision[] = [
    ...(applies === undefined ? [] : [applies]),
    ...repeatCandidates(newestFirst, today),
  ];
  const same =
    key === "" ? undefined : candidates.find((d) => normaliseText(withoutQuote(d.text)) === key);
  if (same) {
    return {
      saved: same.id,
      duplicate: true,
      message: fill(
        isConfirmed(same)
          ? MESSAGES.CAPTURE_DECISION_DUPLICATE
          : MESSAGES.CAPTURE_DECISION_DUPLICATE_REPORTED,
        { id: same.id },
      ),
    };
  }

  const quote = sent.quote === undefined ? "" : lineText(sent.quote);
  const id = await ctx.store.apply({
    kind: "decision",
    decision: {
      date: today,
      origin: "founder",
      source,
      text: quote === "" ? words : `${words}\n\n> ${quote}`,
    },
  });
  return { saved: id, duplicate: false, message: fill(MESSAGES.CAPTURE_DECISION_SAVED, { id }) };
}

/** A quote that already comes in one pair of quotation marks of its own. */
const IN_MARKS = /^["“„]([^"“”„]*)["”“]$/;

/** The quote as a fact line holds it: one line, without marks around it, or "" for none. */
function factQuote(quote: string | undefined): string {
  const one = lineText(quote ?? "");
  return (IN_MARKS.exec(one)?.[1] ?? one).trim();
}

/** Whether `text` already holds `words`, as words of their own. No words are held by any text. */
function holdsWords(text: string, words: string): boolean {
  const key = normaliseText(words);
  if (key === "") return text.includes(words);
  return ` ${normaliseText(text)} `.includes(` ${key} `);
}

/**
 * Whether a saved fact's text says the words behind `key`: as a whole, or before
 * a quotation that closes it, such as the one capture adds. A quote may hold
 * quotation marks itself, so every place where one could open is tried.
 */
function says(saved: string, key: string): boolean {
  if (normaliseText(saved) === key) return true;
  if (!saved.endsWith('"')) return false;
  for (let at = saved.indexOf(' "'); at !== -1; at = saved.indexOf(' "', at + 1)) {
    if (normaliseText(saved.slice(0, at)) === key) return true;
  }
  return false;
}

/**
 * Whether a memory file holds this fact as saved: a fact of one of its
 * `repeatCandidates` says the same (`normaliseText`) and holds the quote, so a
 * quote no saved line has is never lost. Capture appends, so the file's last
 * fact line is its newest.
 */
function holds(file: MemoryFile | undefined, words: string, quote: string, today: string): boolean {
  const key = normaliseText(words);
  if (file === undefined || key === "") return false;
  const newestFirst = file.facts
    .split("\n")
    .flatMap((raw) => readFact(raw) ?? [])
    .reverse();
  return repeatCandidates(newestFirst, today).some(
    (fact) => says(fact.text, key) && holdsWords(fact.text, quote),
  );
}

/**
 * Saves a fact as one line of `memory/<topic>.md`. An assumption (origin
 * `ai`) always goes to memory/open-questions.md. A quote follows the words in
 * quotation marks, inside the same line, so every version of the CLI reads it
 * as ordinary text. A fact that says the same as the file's newest fact, or as
 * one of its facts dated today, is not written again (decision 226) unless it
 * brings a quote that line lacks; the same words as an older fact are saved as
 * the newest line. A memory file that did not load is not in the state; the store
 * refuses to write it (`broken_file`).
 */
async function saveFact(
  sent: Sent,
  source: string,
  ctx: ToolContext,
  state: ReadyState<"decisions">,
): Promise<Saved> {
  const topic = topicOf(sent);
  // The input check made sure of both; the store takes only a slug.
  if (topic === undefined || !isSlug(topic)) throw new Error("capture got a fact without a slug");
  const path = `memory/${topic}.md`;
  const words = lineText(sent.text);
  const file = state.memory.find((m) => m.slug === topic);
  const today = ctx.today();
  const quote = factQuote(sent.quote);
  if (holds(file, words, quote, today)) {
    return {
      saved: path,
      duplicate: true,
      message: fill(MESSAGES.CAPTURE_FACT_DUPLICATE, { path }),
    };
  }

  const said = holdsWords(words, quote) ? words : `${words} "${quote}"`;
  const saved = await ctx.store.apply({
    kind: "fact",
    topic,
    line: factLine({ text: said, origin: sent.origin, date: today, source }),
    date: today,
  });
  return {
    saved,
    duplicate: false,
    message:
      sent.origin === "ai"
        ? MESSAGES.CAPTURE_OPEN_QUESTION_SAVED
        : fill(MESSAGES.CAPTURE_FACT_SAVED, { path: saved }),
  };
}

/**
 * Saves one decision or one fact, with its origin and source. A decision
 * needs origin `founder` (principle 4); a fact goes to the memory file of its
 * topic. The source is the connection's, followed by the call's own.
 */
export const capture = defineTool({
  name: "capture",
  readOnly: false,
  input,
  needs: ["decisions"],
  fixes: { topic: MESSAGES.CAPTURE_TOPIC_FIX },
  async run(sent, ctx, state) {
    const source = writtenSource(ctx.source(), { extra: sent.source });
    return sent.kind === "decision"
      ? saveDecision(sent, source, ctx, state)
      : saveFact(sent, source, ctx, state);
  },
});
