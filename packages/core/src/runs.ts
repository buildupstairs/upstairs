import { z } from "zod";
import {
  assertWritable,
  checkEntry,
  cleanText,
  isRealDate,
  parseLog,
  renderLog,
  reservedKeyIssues,
  type LogEntry,
} from "./log.ts";
import { fail, issuesFromZod, ok, type Issue, type Result } from "./result.ts";

const PATH = "upstairs/runs.md";
const oneLine = z
  .string()
  .min(1)
  .regex(/^[^\n]*$/, "must be one line");

export const RunSchema = z
  .object({
    id: z.string().regex(/^A[1-9][0-9]*$/),
    date: z.string().refine(isRealDate, "not a real date"),
    status: z.enum(["done", "blocked"]),
    agent: oneLine.optional(),
    plan_item: oneLine.optional(),
    minutes: z.number().int().min(0).max(9999).optional(),
    cost_eur: z.number().min(0).max(9999.99).optional(),
    output: oneLine.optional(),
    source: oneLine,
    task: oneLine,
    text: z.string(),
  })
  .strict();

export type Run = z.output<typeof RunSchema>;

const MINUTES = /^\d{1,4}$/;
const COST = /^\d{1,4}(\.\d{1,2})?$/;

export function parseRuns(text: string, path: string): Result<Run[]> {
  const log = parseLog(text, path, "Runs", "## A1 · 2026-11-10 · done");
  if (!log.ok) return log;
  const issues: Issue[] = [];
  const out: Run[] = [];
  for (const e of log.value) {
    const reserved = reservedKeyIssues(e, ["id", "date", "status", "text"], path);
    if (reserved.length > 0) {
      issues.push(...reserved);
      continue;
    }
    const { minutes, cost_eur, ...rest } = e.fields;
    const before = issues.length;
    const numbers: { minutes?: number; cost_eur?: number } = {};
    if (minutes !== undefined) {
      if (MINUTES.test(minutes)) numbers.minutes = Number(minutes);
      else issues.push({ path, message: `${e.id}: minutes: must be whole minutes like 20` });
    }
    if (cost_eur !== undefined) {
      if (COST.test(cost_eur)) numbers.cost_eur = Number(cost_eur);
      else issues.push({ path, message: `${e.id}: cost_eur: must be euros like 0.40` });
    }
    const checked = RunSchema.safeParse({
      id: e.id,
      date: e.date,
      status: e.tag,
      ...rest,
      ...numbers,
      text: e.text,
    });
    if (checked.success) {
      if (issues.length === before) out.push(checked.data);
    } else {
      issues.push(
        ...issuesFromZod(path, checked.error).map((i) => ({
          ...i,
          message: `${e.id}: ${i.message}`,
        })),
      );
    }
  }
  return issues.length > 0 ? { ok: false, issues } : ok(out);
}

function money(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(2);
}

function toEntry(r: Run): LogEntry {
  const fields: Record<string, string> = {};
  if (r.agent !== undefined) fields.agent = r.agent;
  if (r.plan_item !== undefined) fields.plan_item = r.plan_item;
  if (r.minutes !== undefined) fields.minutes = String(r.minutes);
  if (r.cost_eur !== undefined) fields.cost_eur = money(r.cost_eur);
  if (r.output !== undefined) fields.output = r.output;
  fields.source = r.source;
  fields.task = r.task;
  return { id: r.id, date: r.date, tag: r.status, fields, text: r.text };
}

export function renderRuns(runs: Run[]): string {
  for (const r of runs) assertWritable(checkEntry(RunSchema, r, r.text, PATH), r.id);
  return renderLog("Runs", runs.map(toEntry));
}

/** Adds a run at the end, oldest first, with the next free A number. */
export function addRun(runs: Run[], r: Omit<Run, "id">): Result<Run[]> {
  const next = runs.reduce((max, k) => Math.max(max, Number(k.id.slice(1))), 0) + 1;
  const text = cleanText(r.text);
  const checked = checkEntry(RunSchema, { ...r, id: `A${next}`, text }, text, PATH);
  if (!checked.ok) return checked;
  return ok([...runs, checked.value]);
}

/** Sets the status (and the output when given) and appends a result block to the run's text. */
export function updateRun(
  runs: Run[],
  id: string,
  patch: { status: Run["status"]; output?: string; block: string },
): Result<Run[]> {
  const run = runs.find((r) => r.id === id);
  if (!run) return fail(PATH, `${id} is not in runs.md`);
  const block = cleanText(patch.block);
  const text = run.text === "" ? block : `${run.text}\n\n${block}`;
  const updated: Run = { ...run, status: patch.status, text };
  if (patch.output !== undefined) updated.output = patch.output;
  const checked = checkEntry(RunSchema, updated, text, PATH);
  if (!checked.ok) return checked;
  return ok(runs.map((r) => (r.id === id ? checked.value : r)));
}
