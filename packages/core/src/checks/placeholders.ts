// The placeholder check, moved from the Q eval (no-placeholders) in rc Task 7: a draft that still
// holds "[name]", "<Company>", "___", TODO, "{{", "XX" or lorem is not ready for the founder.
// Code is not prose: a fenced block or an inline code span holds brackets, regexes and array
// literals ("[...all, session]", "[A-Z]"), so the check reads around it (rc Task 14's host round).

/** The placeholders `text` holds, in the eval's order and wording; empty when there are none. */
export function placeholders(draft: string): string[] {
  const text = draft.replace(/```[\s\S]*?(?:```|$)/gu, " ").replace(/`[^`\n]+`/gu, " ");
  const found: string[] = [];
  for (const m of text.matchAll(/\[([^\]\n]+)\](?!\()/gu))
    if (!/^(?:[xX ]|\d+)$/u.test(m[1] ?? "")) found.push(m[0]);
  for (const m of text.matchAll(/<[A-Z][a-z]+(?: [A-Za-z]+){0,3}>/gu)) found.push(m[0]);
  if (text.split("\n").some((l) => /_{3,}/u.test(l) && l.trim().replace(/_/gu, "") !== ""))
    found.push("___");
  for (const [re, label] of [
    [/\bTODO\b/u, "TODO"],
    [/\{\{/u, "{{"],
    [/\bXX+\b/u, "XX"],
    [/lorem/iu, "lorem"],
  ] as const)
    if (re.test(text)) found.push(label);
  return found;
}
