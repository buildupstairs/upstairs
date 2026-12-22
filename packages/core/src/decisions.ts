import { z } from "zod";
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
import { issuesFromZod, ok, type Issue, type Result } from "./result.ts";

const PATH = "upstairs/decisions.md";
const oneLine = z
  .string()
  .min(1)
  .regex(/^[^\n]*$/, "must be one line");
/** Principle 4: a decision that did not start with the founder is stored only once the founder confirmed it. */
function confirmMessage(origin: "ai" | "rule" | "data"): string {
  const article = origin === "ai" ? "an" : "a";
  return `${article} ${origin} decision needs confirmed: founder (principle 4)`;
}

export const DecisionSchema = z
  .object({
    id: z.string().regex(/^D[1-9][0-9]*$/),
    date: z.string().refine(isRealDate, "not a real date"),
    origin: z.enum(["founder", "ai", "rule", "data"]),
    source: oneLine,
    confirmed: z.literal("founder").optional(),
    text: z.string(),
  })
  .strict()
  .superRefine((d, ctx) => {
    if (d.origin !== "founder" && d.confirmed !== "founder")
      ctx.addIssue({ code: "custom", message: confirmMessage(d.origin) });
  });

export type Decision = z.output<typeof DecisionSchema>;

/** The source of a choice on the Desk or with `upstairs desk choose`: the card's code. */
const CHOSEN = /^upstairs desk [A-Z][0-9]+$/;
/** The founder's own commands that log what they did to the team and the skills. */
const BOOKKEEPING: ReadonlySet<string> = new Set([
  "upstairs team accept",
  "upstairs team remove",
  "upstairs skills import",
]);

/**
 * Whether the founder confirmed the decision with his own click or command: a choice on a card,
 * an entry marked `confirmed: founder` (`upstairs decide`), or a team or skill command. A decision a tool saved because the
 * founder said it in a chat is the tool's report: its source names the tool.
 */
export function isConfirmed(decision: Decision): boolean {
  return (
    decision.confirmed === "founder" || CHOSEN.test(decision.source) || isBookkeeping(decision)
  );
}

/** A line about the team or a skill, which the agent files and AGENTS.md's team already show. */
export function isBookkeeping(decision: Decision): boolean {
  return decision.origin === "founder" && BOOKKEEPING.has(decision.source);
}

export function parseDecisions(text: string, path: string): Result<Decision[]> {
  const log = parseLog(text, path, "Decisions", "## D1 · 2026-11-08 · founder");
  if (!log.ok) return log;
  const issues: Issue[] = [];
  const out: Decision[] = [];
  for (const e of log.value) {
    const reserved = reservedKeyIssues(e, ["id", "date", "origin", "text"], path);
    if (reserved.length > 0) {
      issues.push(...reserved);
      continue;
    }
    const checked = DecisionSchema.safeParse({
      id: e.id,
      date: e.date,
      origin: e.tag,
      ...e.fields,
      text: e.text,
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

function toEntry(d: Decision): LogEntry {
  const fields: Record<string, string> = { source: d.source };
  if (d.confirmed !== undefined) fields.confirmed = d.confirmed;
  return { id: d.id, date: d.date, tag: d.origin, fields, text: d.text };
}

export function renderDecisions(entries: Decision[]): string {
  for (const d of entries) assertWritable(checkEntry(DecisionSchema, d, d.text, PATH), d.id);
  return renderLog("Decisions", entries.map(toEntry));
}

export function appendDecision(entries: Decision[], d: Omit<Decision, "id">): Result<Decision[]> {
  const next = entries.reduce((max, e) => Math.max(max, Number(e.id.slice(1))), 0) + 1;
  const text = cleanText(d.text);
  const checked = checkEntry(DecisionSchema, { ...d, id: `D${next}`, text }, text, PATH);
  if (!checked.ok) return checked;
  return ok([...entries, checked.value]);
}
