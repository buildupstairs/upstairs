import { describe, expect, it } from "vitest";
import { parseFrontmatter, renderFrontmatter } from "../src/frontmatter.ts";

const P = "upstairs/x.md";
const COMMENT = (line: string): string =>
  `${line}: comments are not kept; remove the # comment or quote the value`;

describe("frontmatter", () => {
  it("splits frontmatter and body", () => {
    const r = parseFrontmatter("---\nname: Lumen\n---\nHello\n", P);
    expect(r).toEqual({ ok: true, value: { data: { name: "Lumen" }, body: "Hello\n" } });
  });
  it("accepts CRLF and a BOM", () => {
    const r = parseFrontmatter("\uFEFF---\r\nname: Lumen\r\n---\r\nHi\r\n", P);
    expect(r).toEqual({ ok: true, value: { data: { name: "Lumen" }, body: "Hi\n" } });
  });
  it("reads --- lines with trailing spaces", () => {
    const r = parseFrontmatter("---  \nname: Lumen\n--- \nHi \n", P);
    expect(r).toEqual({ ok: true, value: { data: { name: "Lumen" }, body: "Hi \n" } });
  });
  it("keeps a body line of three dashes", () => {
    const r = parseFrontmatter("---\nname: Lumen\n---\na\n---\nb\n", P);
    expect(r.ok && r.value.body).toBe("a\n---\nb\n");
  });
  it("reports a missing frontmatter", () => {
    expect(parseFrontmatter("Hello", P)).toEqual({
      ok: false,
      issues: [{ path: P, message: "the file must start with a --- line" }],
    });
  });
  it("reports bad YAML", () => {
    const r = parseFrontmatter("---\nname: [\n---\n", P);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.issues).toHaveLength(1);
      expect(r.issues[0]?.message.startsWith("frontmatter is not valid YAML")).toBe(true);
    }
  });
  it("reports a comment that would drop part of a value", () => {
    expect(parseFrontmatter("---\ntext: Ship pricing page #2\n---\n", P)).toEqual({
      ok: false,
      issues: [{ path: P, message: COMMENT("line 2") }],
    });
  });
  it("reports every comment line with its file line", () => {
    const text = "---\n# note\nname: Lumen\nitems:\n  - a # first\n---\nBody # not yaml\n";
    expect(parseFrontmatter(text, P)).toEqual({
      ok: false,
      issues: [
        { path: P, message: COMMENT("line 2") },
        { path: P, message: COMMENT("line 5") },
      ],
    });
  });
  it("keeps a # that is not a comment", () => {
    const text = "---\na: \"Ship #2\"\nb: 'x # y'\nc: a#b\nd: |\n  # kept\n---\n";
    expect(parseFrontmatter(text, P)).toEqual({
      ok: true,
      value: { data: { a: "Ship #2", b: "x # y", c: "a#b", d: "# kept\n" }, body: "" },
    });
  });
  it("renders canonically", () => {
    const text = renderFrontmatter({ name: "Lumen", stage: 3 }, "Hi\n");
    expect(text).toBe("---\nname: Lumen\nstage: 3\n---\nHi\n");
    const r = parseFrontmatter(text, P);
    expect(r.ok && r.value.data).toEqual({ name: "Lumen", stage: 3 });
  });
  it("renders an empty body as nothing after the closing line", () => {
    expect(renderFrontmatter({ a: 1 }, "")).toBe("---\na: 1\n---\n");
  });
});
