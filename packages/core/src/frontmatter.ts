import { CST, Lexer, parse, stringify } from "yaml";
import { fail, ok, type Issue, type Result } from "./result.ts";

const COMMENT_HELP = "comments are not kept; remove the # comment or quote the value";

/** One issue per YAML comment. `firstLine` is the file line of the YAML's first line. */
function commentIssues(yaml: string, firstLine: number, path: string): Issue[] {
  const issues: Issue[] = [];
  let line = firstLine;
  for (const token of new Lexer().lex(yaml)) {
    if (CST.tokenType(token) === "comment") {
      issues.push({ path, message: `line ${line}: ${COMMENT_HELP}` });
    }
    for (const ch of token) if (ch === "\n") line++;
  }
  return issues;
}

export function parseFrontmatter(
  text: string,
  path: string,
): Result<{ data: unknown; body: string }> {
  const normalized = text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  const isFence = (line: string): boolean => line.trimEnd() === "---";
  if (!isFence(lines[0] ?? "")) return fail(path, "the file must start with a --- line");
  const end = lines.findIndex((line, i) => i > 0 && isFence(line));
  if (end === -1) return fail(path, "the frontmatter must end with a --- line");
  const yaml = lines.slice(1, end).join("\n");
  let data: unknown;
  try {
    data = parse(yaml);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return fail(path, `frontmatter is not valid YAML: ${detail}`);
  }
  // A comment would be lost on the next write, and `text: a #2` would silently lose `#2`.
  const comments = commentIssues(yaml, 2, path);
  if (comments.length > 0) return { ok: false, issues: comments };
  return ok({ data, body: lines.slice(end + 1).join("\n") });
}

export function renderFrontmatter(data: Record<string, unknown>, body: string): string {
  return `---\n${stringify(data, { lineWidth: 0 })}---\n${body}`;
}
