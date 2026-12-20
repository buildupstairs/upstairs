import type { z } from "zod";
import { fail, issuesFromZod, ok, type Issue, type Result } from "./result.ts";

export type LogEntry = {
  id: string;
  date: string;
  tag: string;
  fields: Record<string, string>;
  text: string;
};

const HEADING = /^## (\S+) · (\d{4}-\d{2}-\d{2}) · (\S+)$/;
const FIELD = /^([a-z_]+): (.*)$/;

export function isRealDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/** Message when entry text would not read back as the same text. */
export function textIssue(text: string): string | undefined {
  if (text.split("\n").some((l) => l.startsWith("## ")))
    return "entry text may not have a line that starts with ## ";
  if (text.endsWith("\n")) return "entry text may not end with a newline";
  return undefined;
}

/** Text as the add functions store it: no trailing newlines or spaces, so it reads back the same. */
export function cleanText(text: string): string {
  return text.trimEnd();
}

/** Checks one entry before it is written: its text first, then its schema. */
export function checkEntry<S extends z.ZodType>(
  schema: S,
  value: unknown,
  text: string,
  path: string,
): Result<z.output<S>> {
  const bad = textIssue(text);
  if (bad) return fail(path, bad);
  const checked = schema.safeParse(value);
  if (!checked.success) return { ok: false, issues: issuesFromZod(path, checked.error) };
  return ok(checked.data);
}

/** Throws when a writer gets an entry it would not read back. A caller bug, not file content. */
export function assertWritable(result: Result<unknown>, id: string): void {
  if (!result.ok) throw new Error(result.issues.map((i) => `${id}: ${i.message}`).join("; "));
}

/**
 * Reads a log: `# <title>`, then entries, each a `## <id> · <date> · <tag>`
 * heading, field lines and text. `heading` is an example heading of this log,
 * such as `## D1 · 2026-11-08 · founder`; the issue for a broken heading shows it.
 */
export function parseLog(
  text: string,
  path: string,
  title: string,
  heading: string,
): Result<LogEntry[]> {
  const lines = text
    .replace(/^\uFEFF/, "")
    .replace(/\r\n/g, "\n")
    .split("\n");
  if (lines[0]?.trimEnd() !== `# ${title}`)
    return fail(path, `line 1: the file must start with # ${title}`);
  const issues: Issue[] = [];
  const entries: LogEntry[] = [];
  const seen = new Set<string>();
  let current: { entry: LogEntry; body: string[] } | undefined;
  // After a heading that does not match, its body lines are skipped, not reported one by one.
  let skipping = false;

  const finish = (): void => {
    if (!current) return;
    const { entry, body } = current;
    let i = 0;
    while (i < body.length && body[i] !== "") {
      const m = FIELD.exec(body[i] as string);
      if (!m) break;
      const key = m[1] as string;
      if (Object.hasOwn(entry.fields, key)) {
        issues.push({ path, message: `${entry.id}: ${key} is written twice` });
      }
      entry.fields[key] = m[2] as string;
      i++;
    }
    const rest = body.slice(i);
    while (rest.length > 0 && rest[rest.length - 1] === "") rest.pop();
    if (rest.length > 0 && rest[0] === "") rest.shift();
    entry.text = rest.join("\n");
    entries.push(entry);
    current = undefined;
  };

  for (let n = 1; n < lines.length; n++) {
    const line = lines[n] as string;
    const m = HEADING.exec(line.trimEnd());
    if (m) {
      finish();
      skipping = false;
      const [, id, date, tag] = m as unknown as [string, string, string, string];
      if (!isRealDate(date))
        issues.push({ path, message: `line ${n + 1}: ${date} is not a real date` });
      if (seen.has(id)) issues.push({ path, message: `line ${n + 1}: ${id} is used twice` });
      seen.add(id);
      current = { entry: { id, date, tag, fields: {}, text: "" }, body: [] };
    } else if (line.startsWith("## ")) {
      issues.push({ path, message: `line ${n + 1}: entry heading must look like ${heading}` });
      finish();
      skipping = true;
    } else if (skipping) {
      continue;
    } else if (current) {
      current.body.push(line);
    } else if (line !== "") {
      issues.push({ path, message: `line ${n + 1}: text before the first entry heading` });
    }
  }
  finish();
  return issues.length > 0 ? { ok: false, issues } : ok(entries);
}

export function renderLog(title: string, entries: LogEntry[]): string {
  if (entries.length === 0) return `# ${title}\n`;
  const blocks = entries.map((e) => {
    const lines = [`## ${e.id} · ${e.date} · ${e.tag}`];
    for (const [k, v] of Object.entries(e.fields)) lines.push(`${k}: ${v}`);
    lines.push("", e.text);
    return `${lines.join("\n")}\n`;
  });
  return `# ${title}\n\n${blocks.join("\n")}`;
}

/** Issues for field lines whose key is already carried by the entry heading or body. */
export function reservedKeyIssues(entry: LogEntry, reserved: string[], path: string): Issue[] {
  return Object.keys(entry.fields)
    .filter((k) => reserved.includes(k))
    .map((k) => ({
      path,
      message: `${entry.id}: ${k} belongs in the heading, not in a field line`,
    }));
}
