import { z } from "zod";
import type { Agent } from "../../agent.ts";
import { BOUNDS, charCount } from "../../bounds.ts";
import { isConfirmed, type Decision } from "../../decisions.ts";
import { isSlug } from "../../document.ts";
import { FOLDER } from "../../folder.ts";
import { isRealDate } from "../../log.ts";
import type { Plan } from "../../plan.ts";
import { questionOf, type QuestionCard } from "../../question.ts";
import { decisionStatus, type DecisionStatus } from "../../reported.ts";
import type { Issue } from "../../result.ts";
import { ToolFailure, type ToolName } from "../frame.ts";
import { fill } from "../messages.ts";
import { brokenFile } from "../store.ts";
import { lineText } from "../text.ts";
import { MESSAGES } from "../texts.ts";

// Pieces several tools share: the input types of "The tools" (plan P4) and
// the lists more than one tool gives back.

/** `text(a, b)`: a trimmed string of a to b characters that may hold line breaks. */
export function text(min: number, max: number) {
  return z.string().trim().min(min).max(max);
}

/**
 * `line(a, b)`: a trimmed string of a to b characters that the tool makes one
 * line. The length is checked again after `lineText`, which can drop
 * characters, so the value never ends up shorter than `min`.
 */
export function line(min: number, max: number) {
  return z.string().trim().min(min).max(max).transform(lineText).pipe(z.string().min(min));
}

/** A desk card code such as `G07` or `P12`. */
export const cardCode = z
  .string()
  .max(5)
  .regex(/^[PGRC][0-9]{2,4}$/);

/** A plan item id such as `P1`. */
export const planId = z
  .string()
  .max(5)
  .regex(/^P[1-9][0-9]{0,3}$/);

/** A run id such as `A1`. */
export const runId = z
  .string()
  .max(7)
  .regex(/^A[1-9][0-9]{0,5}$/);

/** `slug`: core `isSlug`, at most 60 characters, such as `juno` or `open-questions`. */
export const slug = z.string().max(60).refine(isSlug, { message: MESSAGES.SLUG_PROBLEM });

/**
 * Where a decision or a fact came from, as the file holds it: a decision's
 * origin from its log heading, a fact's from the Upstairs suffix of its line,
 * and `unknown` for a line without one, such as a line written by hand.
 */
export type Origin = Decision["origin"] | "unknown";

/** The origins core stores for a decision; a fact's suffix uses the same. */
const ORIGINS = ["founder", "ai", "rule", "data"] as const satisfies readonly Decision["origin"][];
/** Compiles only while ORIGINS holds every origin core stores. */
type NoneMissing<T extends never> = T;
type _EveryOrigin = NoneMissing<Exclude<Decision["origin"], (typeof ORIGINS)[number]>>;

/**
 * The suffix `capture` writes at the end of a fact line:
 * `<text> (<origin>, <date>, <source>)`. The text is matched greedily, so the
 * last such suffix counts and a source may hold commas and parentheses.
 */
const SUFFIX = new RegExp(
  `^(.*\\S)\\s+\\((${ORIGINS.join("|")}), (\\d{4}-\\d{2}-\\d{2}), (.+)\\)$`,
);
/** A Markdown heading in a memory file: structure, not a fact. */
const HEADING = /^#{1,6}(\s|$)/;

function isOrigin(value: string | undefined): value is Decision["origin"] {
  return ORIGINS.some((origin) => origin === value);
}

/** A fact as one line of a memory file holds it. `date` is there only with the Upstairs suffix. */
export type Fact = { text: string; origin: Origin; date?: string };

/**
 * The fact on one line of a memory file, a leading `- ` dropped, or undefined
 * for a blank line or a heading. A line without the Upstairs suffix is a fact
 * of origin `unknown`.
 */
export function readFact(raw: string): Fact | undefined {
  const trimmed = raw.trim();
  if (trimmed === "" || HEADING.test(trimmed)) return undefined;
  const body = trimmed.startsWith("- ") ? trimmed.slice(2).trim() : trimmed;
  const [, said, origin, date] = SUFFIX.exec(body) ?? [];
  if (said !== undefined && isOrigin(origin) && date !== undefined && isRealDate(date)) {
    return { text: said, origin, date };
  }
  return { text: body, origin: "unknown" };
}

/**
 * The line `capture` writes for a fact: `- <text> (<origin>, <date>, <source>)`.
 * `text` and `source` must be one line each. The source's parentheses become
 * square brackets: `readFact` reads the last suffix of a line, so a source
 * that held one of its own, such as `x) (founder, 2026-11-01, y`, would give
 * the fact another origin.
 */
export function factLine(fact: {
  text: string;
  origin: Decision["origin"];
  date: string;
  source: string;
}): string {
  const source = fact.source.replace(/\(/g, "[").replace(/\)/g, "]");
  return `- ${fact.text} (${fact.origin}, ${fact.date}, ${source})`;
}

/**
 * Characters nobody sees: format characters such as a zero-width space or a bidi mark, and the
 * fillers Unicode lets a reader leave out. A name that holds one can look like another name.
 */
const UNSEEN = /[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;
/** One line without control characters (`lineText`) and without characters nobody sees. */
const visible = (text: string): string => lineText(text.replace(UNSEEN, ""));
/** Who wrote it, when the client's name holds nothing a reader sees. */
const UNNAMED = "client";

/** The longest source a tool writes, in characters (code points). */
export const SOURCE_MAX = 120;

/**
 * Who wrote what a tool writes, as one line of at most SOURCE_MAX characters:
 * the connection's source, `<agent> via ` before it when the call names an
 * agent, and `, <extra>` after it when the call gives a source of its own
 * (`capture`). The cap holds whatever the connection or the call gives, and
 * cuts between code points, so no half of a surrogate pair is written. A
 * connection without a source is a bug of the server that built the context.
 */
export function writtenSource(
  connection: string,
  over: { agent?: string; extra?: string } = {},
): string {
  if (lineText(connection) === "") throw new Error("the connection gave no source");
  // A name of nothing but characters nobody sees still names a client.
  const own = visible(connection) || UNNAMED;
  // "upstairs …" is how the Desk and the CLI sign what the founder did himself (isConfirmed), so
  // no client gets there by its name.
  const connected = /^upstairs\b/iu.test(own) ? `client ${own}` : own;
  const named = over.agent === undefined ? connected : `${over.agent} via ${connected}`;
  const extra = over.extra === undefined ? "" : visible(over.extra);
  const full = lineText(extra === "" ? named : `${named}, ${extra}`);
  return Array.from(full).slice(0, SOURCE_MAX).join("").trimEnd();
}

/**
 * A decision as the read tools give it. `status` says whether it applies: a
 * confirmed one always beats a reported one (decision 791). The origin is the
 * one its log entry holds; `confirmed: "founder"` is there exactly when the
 * entry has it (principle 7). `question` is there for a choice on a card: the
 * card's title, which the text answers (`questionOf`).
 */
export type DecisionItem = Pick<Decision, "id" | "date" | "origin" | "confirmed" | "text"> & {
  status: DecisionStatus;
  question?: string;
};

/** The fields of a decision the read tools give, `confirmed` only when the log has it. */
export function decisionItem(
  d: Decision,
  desk: readonly QuestionCard[],
  decisions: readonly Decision[],
): DecisionItem {
  const question = questionOf(d, desk, decisions);
  return {
    id: d.id,
    date: d.date,
    origin: d.origin,
    status: decisionStatus(d),
    ...(d.confirmed === undefined ? {} : { confirmed: d.confirmed }),
    ...(question === undefined ? {} : { question }),
    text: d.text,
  };
}

/**
 * The decisions in the order they apply: the confirmed ones, then the reported
 * ones, each group with the latest in the log first (decision 791). "Newer"
 * means later in the log, not a later date (decision 370).
 */
export function inForceOrder(decisions: readonly Decision[]): Decision[] {
  const latest = [...decisions].reverse();
  return [...latest.filter(isConfirmed), ...latest.filter((d) => !isConfirmed(d))];
}

/** The first `count` decisions in the order they apply, as the read tools give them. */
export function decisionItems(
  decisions: readonly Decision[],
  desk: readonly QuestionCard[],
  count: number,
): DecisionItem[] {
  return inForceOrder(decisions)
    .slice(0, count)
    .map((d) => decisionItem(d, desk, decisions));
}

/**
 * Refuses a plan item that this week's plan does not have, and names the ones
 * it has, so a card or a run never links to an item plan.md lacks.
 */
export function checkPlanItem(plan: Plan, id: string): void {
  if (plan.items.some((item) => item.id === id)) return;
  const fix =
    plan.items.length === 0
      ? MESSAGES.NO_PLAN_ITEMS_FIX
      : fill(MESSAGES.PLAN_ITEM_NOT_FOUND_FIX, { items: plan.items.map((i) => i.id).join(", ") });
  throw new ToolFailure("invalid_input", fill(MESSAGES.PLAN_ITEM_NOT_FOUND_MESSAGE, { id }), fix);
}

/** The characters a run that reports a finished item keeps free: "Keep open" adds a block to it. */
const ANSWER_ROOM = 200;

/**
 * Refuses a field that would leave a run no room for the founder's answer to its report, in the
 * words and with the fix a field that is too long gets from its schema. `text` is the run's
 * whole text with the field's `value` in it.
 */
export function checkAnswerRoom(tool: ToolName, field: string, value: string, text: string): void {
  const over = charCount(text) - (BOUNDS.body - ANSWER_ROOM);
  if (over <= 0) return;
  const most = Math.max(0, charCount(value) - over);
  throw new ToolFailure(
    "invalid_input",
    fill(MESSAGES.INPUT_PROBLEM_MESSAGE, {
      path: field,
      "zod message": `Too big: expected string to have <=${most} characters`,
    }),
    fill(MESSAGES.INPUT_FIX, { path: field, tool }),
  );
}

/** A name as `findAgent` compares it: one line, lower case, composed (NFC). */
function nameKey(name: string): string {
  return lineText(name).toLowerCase().normalize("NFC");
}

const AGENTS_DIR = `${FOLDER}/agents/`;

/**
 * The agent with this slug or name, in any case and either Unicode form.
 * A slug wins over a name; of two agents with one name, the first by file
 * name wins. When none matches, a broken agent file may hold the agent: the
 * state leaves such a file out, so `issues` (the same load's) name it. Then
 * the refusal is `broken_file` for `agents/<wanted>.md` if that file is
 * broken, or else for the first broken agent file. Only without a broken
 * agent file is it `not_found` with the team's slugs.
 */
export function findAgent(
  agents: readonly Agent[],
  wanted: string,
  issues: readonly Issue[],
): Agent {
  const key = nameKey(wanted);
  const agent = agents.find((a) => a.slug === key) ?? agents.find((a) => nameKey(a.name) === key);
  if (agent) return agent;

  const broken = issues.filter((i) => i.path.startsWith(AGENTS_DIR) && i.path.endsWith(".md"));
  const own = `${AGENTS_DIR}${key}.md`;
  const path = broken.some((i) => i.path === own) ? own : broken[0]?.path;
  if (path !== undefined)
    throw brokenFile(
      path,
      broken.filter((i) => i.path === path),
    );

  const fix =
    agents.length === 0
      ? MESSAGES.NO_AGENTS_FIX
      : fill(MESSAGES.AGENT_NOT_FOUND_FIX, { agents: agents.map((a) => a.slug).join(", ") });
  throw new ToolFailure(
    "not_found",
    fill(MESSAGES.AGENT_NOT_FOUND_MESSAGE, { agent: wanted }),
    fix,
  );
}
