import { describe, expect, it } from "vitest";
import { ROOT_IMPORT, NESTED_IMPORT, hasImport, withImport } from "../src/claude-md.ts";

// The texts are `latin1` strings, as claude-md.ts reads files: one character
// per byte. The UTF-8 byte order mark is the three bytes EF BB BF.
const BOM = "\u00ef\u00bb\u00bf";
const ROOT = ROOT_IMPORT.accepted;
const NESTED = NESTED_IMPORT.accepted;

describe("hasImport", () => {
  it("finds the import as a whole line, also with trailing spaces or a CR", () => {
    for (const text of [
      "@AGENTS.md\n",
      "@AGENTS.md",
      "# Ours\n\n@AGENTS.md\n\nMore.\n",
      "@AGENTS.md  \n",
      "@AGENTS.md\t\r\n",
      "# Ours\r\n@AGENTS.md\r\n",
      `${BOM}@AGENTS.md\n# Ours\n`,
    ]) {
      expect(hasImport(text, ROOT), JSON.stringify(text)).toBe(true);
    }
  });

  it("counts @./AGENTS.md as the same import", () => {
    expect(hasImport("# Ours\n@./AGENTS.md\n", ROOT)).toBe(true);
    expect(hasImport("@./AGENTS.md", ROOT)).toBe(true);
  });

  it("does not count an import in a sentence, a code span, a fence, a comment or front matter", () => {
    for (const text of [
      "",
      "\n",
      "# Ours\n",
      "See @AGENTS.md for more.\n",
      "`@AGENTS.md`\n",
      "@AGENTS.mdx\n",
      "@agents.md\n",
      "@AGENTS.md.bak\n",
      "- @AGENTS.md\n",
      "    @AGENTS.md\n",
      "```\n@AGENTS.md\n```\n",
      "~~~md\n@AGENTS.md\n~~~\n",
      "````\n```\n@AGENTS.md\n````\n",
      "<!--\n@AGENTS.md\n-->\n",
      "<!-- old:\n@AGENTS.md\nend -->\n",
      "---\nimport: x\n@AGENTS.md\n---\n# Ours\n",
      "@../AGENTS.md\n",
    ]) {
      expect(hasImport(text, ROOT), JSON.stringify(text)).toBe(false);
    }
  });

  it("finds the import after a fence or a comment closes", () => {
    expect(hasImport("```\ncode\n```\n@AGENTS.md\n", ROOT)).toBe(true);
    expect(hasImport("<!-- note -->\n@AGENTS.md\n", ROOT)).toBe(true);
    expect(hasImport("<!--\nnote\n-->\n@AGENTS.md\n", ROOT)).toBe(true);
    expect(hasImport("---\ntitle: x\n---\n@AGENTS.md\n", ROOT)).toBe(true);
  });

  it("reads .claude/CLAUDE.md with the path one folder up", () => {
    expect(hasImport("@../AGENTS.md\n", NESTED)).toBe(true);
    expect(hasImport("@./../AGENTS.md\n", NESTED)).toBe(true);
    // In .claude/CLAUDE.md, @AGENTS.md would be .claude/AGENTS.md.
    expect(hasImport("@AGENTS.md\n", NESTED)).toBe(false);
  });

  it("reads a very large file", () => {
    const big = `${"A line of the founder's notes.\n".repeat(200_000)}@AGENTS.md\n`;
    expect(big.length).toBeGreaterThan(5_000_000);
    expect(hasImport(big, ROOT)).toBe(true);
    expect(hasImport(big.slice(0, -"@AGENTS.md\n".length), ROOT)).toBe(false);
  });
});

describe("withImport", () => {
  it("puts the line and one blank line at the very top and keeps the rest", () => {
    expect(withImport("# Ours\n", "@AGENTS.md")).toBe("@AGENTS.md\n\n# Ours\n");
    expect(withImport("# Ours", "@AGENTS.md")).toBe("@AGENTS.md\n\n# Ours");
    expect(withImport("\n\n# Ours\n", "@AGENTS.md")).toBe("@AGENTS.md\n\n\n\n# Ours\n");
    expect(withImport("# Ours\n", "@../AGENTS.md")).toBe("@../AGENTS.md\n\n# Ours\n");
  });

  it("writes only the line into an empty file", () => {
    expect(withImport("", "@AGENTS.md")).toBe("@AGENTS.md\n");
    expect(withImport(BOM, "@AGENTS.md")).toBe(`${BOM}@AGENTS.md\n`);
  });

  it("keeps CRLF line endings", () => {
    expect(withImport("# Ours\r\nMore.\r\n", "@AGENTS.md")).toBe(
      "@AGENTS.md\r\n\r\n# Ours\r\nMore.\r\n",
    );
  });

  it("keeps a byte order mark first", () => {
    expect(withImport(`${BOM}# Ours\n`, "@AGENTS.md")).toBe(`${BOM}@AGENTS.md\n\n# Ours\n`);
    expect(withImport(`${BOM}# Ours\r\n`, "@AGENTS.md")).toBe(`${BOM}@AGENTS.md\r\n\r\n# Ours\r\n`);
  });

  it("goes below the front matter, so the front matter stays first", () => {
    expect(withImport("---\ntitle: Ours\n---\n# Ours\n", "@AGENTS.md")).toBe(
      "---\ntitle: Ours\n---\n@AGENTS.md\n\n# Ours\n",
    );
    expect(withImport(`${BOM}---\r\na: b\r\n---\r\nText\r\n`, "@AGENTS.md")).toBe(
      `${BOM}---\r\na: b\r\n---\r\n@AGENTS.md\r\n\r\nText\r\n`,
    );
    expect(withImport("---\na: b\n---", "@AGENTS.md")).toBe("---\na: b\n---\n@AGENTS.md\n");
    expect(withImport("---\na: b\n...\nText\n", "@AGENTS.md")).toBe(
      "---\na: b\n...\n@AGENTS.md\n\nText\n",
    );
  });

  it("treats a --- line without a closing line as text", () => {
    expect(withImport("---\n# Ours\n", "@AGENTS.md")).toBe("@AGENTS.md\n\n---\n# Ours\n");
  });

  it("puts the line above a file that starts with a fenced block", () => {
    const text = "```\n@AGENTS.md\n```\n";
    expect(withImport(text, "@AGENTS.md")).toBe(`@AGENTS.md\n\n${text}`);
  });

  it("gives a text that hasImport then finds, once", () => {
    for (const text of [
      "",
      "# Ours\n",
      "# Ours\r\n",
      `${BOM}# Ours\n`,
      "```\nopen fence",
      "<!--\nopen comment",
    ]) {
      const next = withImport(text, "@AGENTS.md");
      expect(hasImport(next, ROOT), JSON.stringify(text)).toBe(true);
      expect(next.endsWith(text.replace(BOM, "")), JSON.stringify(text)).toBe(true);
    }
    expect(hasImport(withImport("---\na: b\n---\n", "@AGENTS.md"), ROOT)).toBe(true);
  });
});
