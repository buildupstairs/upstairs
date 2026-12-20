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
import { WeekStartSchema } from "./plan.ts";
import { issuesFromZod, ok, type Issue, type Result } from "./result.ts";

const PATH = "upstairs/parked.md";
const oneLine = z
  .string()
  .min(1)
  .regex(/^[^\n]*$/, "must be one line");

export const ParkedSchema = z
  .object({
    id: z.string().regex(/^I[1-9][0-9]*$/),
    date: z.string().refine(isRealDate, "not a real date"),
    status: z.enum(["open", "done", "dropped"]),
    agent: oneLine.optional(),
    plan_week: WeekStartSchema,
    reason: oneLine,
    text: z.string(),
  })
  .strict();

export type ParkedIdea = z.output<typeof ParkedSchema>;

export function parseParked(text: string, path: string): Result<ParkedIdea[]> {
  const log = parseLog(text, path, "Parked ideas", "## I1 · 2026-11-08 · open");
  if (!log.ok) return log;
  const issues: Issue[] = [];
  const out: ParkedIdea[] = [];
  for (const e of log.value) {
    const reserved = reservedKeyIssues(e, ["id", "date", "status", "text"], path);
    if (reserved.length > 0) {
      issues.push(...reserved);
      continue;
    }
    const checked = ParkedSchema.safeParse({
      id: e.id,
      date: e.date,
      status: e.tag,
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

function toEntry(p: ParkedIdea): LogEntry {
  const fields: Record<string, string> = {};
  if (p.agent !== undefined) fields.agent = p.agent;
  fields.plan_week = p.plan_week;
  fields.reason = p.reason;
  return { id: p.id, date: p.date, tag: p.status, fields, text: p.text };
}

export function renderParked(entries: ParkedIdea[]): string {
  for (const p of entries) assertWritable(checkEntry(ParkedSchema, p, p.text, PATH), p.id);
  return renderLog("Parked ideas", entries.map(toEntry));
}

export function addParked(
  entries: ParkedIdea[],
  p: Omit<ParkedIdea, "id" | "status">,
): Result<ParkedIdea[]> {
  const next = entries.reduce((max, e) => Math.max(max, Number(e.id.slice(1))), 0) + 1;
  const text = cleanText(p.text);
  const idea = { ...p, id: `I${next}`, status: "open", text };
  const checked = checkEntry(ParkedSchema, idea, text, PATH);
  if (!checked.ok) return checked;
  return ok([...entries, checked.value]);
}
