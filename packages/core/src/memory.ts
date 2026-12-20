import { z } from "zod";
import { fileSlug, isSlug, readDocument } from "./document.ts";
import { renderFrontmatter } from "./frontmatter.ts";
import { isRealDate } from "./log.ts";
import { fail, ok, type Result } from "./result.ts";

const MemoryFrontmatter = z
  .object({
    title: z.string().min(1),
    updated: z.string().refine(isRealDate, "must be a date like 2026-11-08"),
  })
  .strict();

export const MemoryFileSchema = MemoryFrontmatter.extend({
  slug: z.string().refine(isSlug, "must be a slug like customers"),
  facts: z.string(),
});

export type MemoryFile = { slug: string; title: string; updated: string; facts: string };

export function parseMemory(text: string, path: string): Result<MemoryFile> {
  const slug = fileSlug(path);
  if (!isSlug(slug)) return fail(path, "file name must be a slug like customers");
  const doc = readDocument(text, path, MemoryFrontmatter);
  if (!doc.ok) return doc;
  const d = doc.value.data;
  return ok({ slug, title: d.title, updated: d.updated, facts: doc.value.body });
}

/**
 * Adds one line to a memory file; a missing file is created with a title made
 * from the slug. `updated` becomes `date`.
 */
export function appendFact(
  file: MemoryFile | undefined,
  slug: string,
  line: string,
  date: string,
): MemoryFile {
  if (file === undefined) {
    const words = slug.replace(/-/g, " ");
    const title = `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
    return { slug, title, updated: date, facts: `${line}\n` };
  }
  const kept = file.facts.trimEnd();
  return { ...file, updated: date, facts: kept === "" ? `${line}\n` : `${kept}\n${line}\n` };
}

export function renderMemory(value: MemoryFile): string {
  return renderFrontmatter({ title: value.title, updated: value.updated }, value.facts);
}
