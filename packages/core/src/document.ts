import type { z } from "zod";
import { parseFrontmatter } from "./frontmatter.ts";
import { fail, issuesFromZod, ok, type Result } from "./result.ts";

/** Reads a frontmatter file and checks its data with a strict zod schema. */
export function readDocument<S extends z.ZodType>(
  text: string,
  path: string,
  schema: S,
): Result<{ data: z.output<S>; body: string }> {
  const parsed = parseFrontmatter(text, path);
  if (!parsed.ok) return parsed;
  if (parsed.value.data === null || parsed.value.data === undefined) {
    return fail(path, "the frontmatter is empty");
  }
  const checked = schema.safeParse(parsed.value.data);
  if (!checked.success) return { ok: false, issues: issuesFromZod(path, checked.error) };
  return ok({ data: checked.data, body: parsed.value.body });
}

/**
 * What a loose schema read, its keys split (0.1.2): the ones this version knows, and the rest as
 * the file holds them. A key this version does not know is kept, never used.
 */
export function splitKnown(
  read: Record<string, unknown>,
  known: ReadonlySet<string>,
): { known: Record<string, unknown>; unknown: Record<string, unknown> } {
  const out = { known: {} as Record<string, unknown>, unknown: {} as Record<string, unknown> };
  for (const [key, value] of Object.entries(read)) {
    out[known.has(key) ? "known" : "unknown"][key] = value;
  }
  return out;
}

/** Puts kept keys back after the known ones; a known one always stands. */
export function withUnknown(
  known: Record<string, unknown>,
  unknown: Readonly<Record<string, unknown>> | undefined,
): Record<string, unknown> {
  return { ...known, ...splitKnown(unknown ?? {}, new Set(Object.keys(known))).unknown };
}

export function fileSlug(path: string): string {
  const name = path.split(/[\\/]/).pop() ?? "";
  return name.replace(/\.md$/, "");
}

// Windows device names: a file named con.md or lpt1.md cannot be created or
// read there, so a slug never is one.
const DEVICE = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;

/** Lower-case letters and digits in parts joined by single dashes, and no Windows device name. */
export function isSlug(s: string): boolean {
  return /^[a-z0-9]+(-[a-z0-9]+)*$/.test(s) && !DEVICE.test(s);
}
