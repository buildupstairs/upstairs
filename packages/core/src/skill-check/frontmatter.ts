import { parse } from "yaml";
import { z } from "zod";

/**
 * The frontmatter of a skill's SKILL.md, read leniently. Core's `parseFrontmatter`
 * refuses YAML comments (it rewrites its files), but a skill from elsewhere may
 * carry them, so the check reads the YAML on its own. Never throws.
 */
export type SkillFrontmatter = {
  name: string | null;
  description: string | null;
  license: string | null;
  /** The tools `allowed-tools` names, or null when it is absent. */
  allowedTools: string[] | null;
};

const Data = z.record(z.string(), z.unknown());
const Text = z.string();
const Tools = z.union([z.string(), z.array(z.string())]);

/**
 * A tool name with an optional scope in parentheses: `Read`, `Bash(git status:*)`.
 * The scope is bounded and holds no `(`, so an unclosed `(` stays linear.
 */
const TOOL = /[A-Za-z_][\w.-]*(?:\([^()\n]{0,200}\))?/g;

function tools(value: unknown): string[] | null {
  const parsed = Tools.safeParse(value);
  if (!parsed.success) return value === undefined ? null : [String(value)];
  const items = typeof parsed.data === "string" ? [parsed.data] : parsed.data;
  // `*` names every tool.
  return items.flatMap((item) => [
    ...(item.match(TOOL) ?? []),
    ...(/(?:^|[\s,])\*(?:$|[\s,])/.test(item) ? ["*"] : []),
  ]);
}

/** The frontmatter of `text`, or null when it has none or it is not a YAML mapping. */
export function readSkillFrontmatter(text: string): SkillFrontmatter | null {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  const isFence = (line: string): boolean => line.trimEnd() === "---";
  if (!isFence(lines[0] ?? "")) return null;
  const end = lines.findIndex((line, i) => i > 0 && isFence(line));
  if (end === -1) return null;
  let raw: unknown;
  try {
    raw = parse(lines.slice(1, end).join("\n"), { maxAliasCount: 50 });
  } catch {
    return null;
  }
  const data = Data.safeParse(raw);
  if (!data.success) return null;
  const field = (key: string): string | null => {
    const value = Text.safeParse(data.data[key]);
    return value.success ? value.data : null;
  };
  return {
    name: field("name"),
    description: field("description"),
    license: field("license"),
    allowedTools: tools(data.data["allowed-tools"]),
  };
}
