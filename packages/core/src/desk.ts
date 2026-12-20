import { z } from "zod";
import { ROOM_LETTER, type Room } from "./agent.ts";
import {
  assertWritable,
  checkEntry,
  cleanText,
  isRealDate,
  parseLog,
  reservedKeyIssues,
  renderLog,
  type LogEntry,
} from "./log.ts";
import { fail, issuesFromZod, ok, type Issue, type Result } from "./result.ts";

const PATH = "upstairs/desk.md";
const oneLine = z
  .string()
  .min(1)
  .regex(/^[^\n]*$/, "must be one line");

export const DeskSchema = z
  .object({
    code: z.string().regex(/^[PGRC][0-9]{2,}$/),
    date: z.string().refine(isRealDate, "not a real date"),
    kind: z.enum([
      "decision",
      "review",
      "parked_review",
      "budget_paused",
      "replace",
      "approve",
      "connection",
    ]),
    status: z.enum(["open", "done", "dismissed"]),
    agent: oneLine.optional(),
    plan_item: oneLine.optional(),
    source: oneLine,
    title: oneLine.refine((t) => !t.includes("**"), "may not contain **"),
    text: z.string(),
  })
  .strict();

export type DeskCard = z.output<typeof DeskSchema>;

const TITLE_LINE = /^\*\*(.+)\*\*$/;

export function parseDesk(text: string, path: string): Result<DeskCard[]> {
  const log = parseLog(text, path, "Desk", "## G01 · 2026-11-08 · decision");
  if (!log.ok) return log;
  const issues: Issue[] = [];
  const out: DeskCard[] = [];
  for (const e of log.value) {
    const reserved = reservedKeyIssues(e, ["code", "id", "date", "kind", "text", "title"], path);
    if (reserved.length > 0) {
      issues.push(...reserved);
      continue;
    }
    const lines = e.text.split("\n");
    const m = TITLE_LINE.exec((lines[0] ?? "").trimEnd());
    if (!m) {
      issues.push({ path, message: `${e.id}: the entry text must start with a **title** line` });
      continue;
    }
    const rest = lines.slice(1);
    if (rest.length > 0 && rest[0] === "") rest.shift();
    const checked = DeskSchema.safeParse({
      code: e.id,
      date: e.date,
      kind: e.tag,
      ...e.fields,
      title: m[1],
      text: rest.join("\n"),
    });
    if (checked.success) out.push(checked.data);
    else
      issues.push(
        ...issuesFromZod(path, checked.error).map((i) => ({
          ...i,
          message: `${e.id}: ${i.message}`,
        })),
      );
  }
  return issues.length > 0 ? { ok: false, issues } : ok(out);
}

function toEntry(c: DeskCard): LogEntry {
  const fields: Record<string, string> = { status: c.status };
  if (c.agent !== undefined) fields.agent = c.agent;
  if (c.plan_item !== undefined) fields.plan_item = c.plan_item;
  fields.source = c.source;
  const text = c.text === "" ? `**${c.title}**` : `**${c.title}**\n\n${c.text}`;
  return { id: c.code, date: c.date, tag: c.kind, fields, text };
}

export function renderDesk(cards: DeskCard[]): string {
  for (const c of cards) assertWritable(checkEntry(DeskSchema, c, c.text, PATH), c.code);
  return renderLog("Desk", cards.map(toEntry));
}

/** Appends a block to a card's text after a blank line. Status and position stay. */
export function appendToCard(cards: DeskCard[], code: string, block: string): Result<DeskCard[]> {
  const card = cards.find((c) => c.code === code);
  if (!card) return fail(PATH, `${code} is not on the desk`);
  const add = cleanText(block);
  const text = card.text === "" ? add : `${card.text}\n\n${add}`;
  const checked = checkEntry(DeskSchema, { ...card, text }, text, PATH);
  if (!checked.ok) return checked;
  return ok(cards.map((c) => (c.code === code ? checked.value : c)));
}

export function addCard(
  cards: DeskCard[],
  c: Omit<DeskCard, "code" | "status">,
  room: Room,
): Result<DeskCard[]> {
  const letter = ROOM_LETTER[room];
  const next =
    cards.reduce(
      (max, k) => (k.code.startsWith(letter) ? Math.max(max, Number(k.code.slice(1))) : max),
      0,
    ) + 1;
  const code = `${letter}${String(next).padStart(2, "0")}`;
  const text = cleanText(c.text);
  const checked = checkEntry(DeskSchema, { ...c, code, status: "open", text }, text, PATH);
  if (!checked.ok) return checked;
  return ok([checked.value, ...cards]);
}

/** One option of a decision card: `<n>. <label>: <effect>`, where `line` is the text after `<n>. `. */
export type CardOption = { n: number; line: string; label: string; effect: string };

const ENDS_OPTIONS = /^### (?:Result|Blocked), /;

/**
 * A card's options, read from its text by call 237's rule, as the database's
 * `private.card_options` reads them: only a decision card has options; the text
 * up to the first line that starts with `### Result, ` or `### Blocked, `
 * counts; in it, the lines after the last line that is exactly `Options:`, up
 * to the next blank line or the end of that part, must be exactly `1. …`,
 * `2. …` and optionally `3. …`; each splits into label and effect at its first
 * `": "`, both non-empty. Anything else gives `null`.
 */
export function cardOptions(card: Pick<DeskCard, "kind" | "text">): CardOption[] | null {
  if (card.kind !== "decision") return null;
  const lines = card.text.split("\n");
  const end = lines.findIndex((line) => ENDS_OPTIONS.test(line));
  const part = end === -1 ? lines : lines.slice(0, end);
  const start = part.lastIndexOf("Options:");
  if (start === -1) return null;
  const options: CardOption[] = [];
  for (const raw of part.slice(start + 1)) {
    if (raw === "") break;
    const n = options.length + 1;
    if (n > 3 || !raw.startsWith(`${n}. `)) return null;
    const line = raw.slice(3);
    const at = line.indexOf(": ");
    if (at < 1 || at + 2 >= line.length) return null;
    options.push({ n, line, label: line.slice(0, at), effect: line.slice(at + 2) });
  }
  return options.length < 2 ? null : options;
}
