import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { validateFolder } from "../src/folder.ts";
import {
  appendConflicts,
  parseConflicts,
  renderConflicts,
  type ConflictEntry,
} from "../src/sync-conflicts.ts";

const PATH = "upstairs/sync-conflicts.md";

const decision: ConflictEntry = {
  date: "2026-11-21",
  record: "decisions.md D2",
  won: "database",
  message:
    "A recorded decision does not change, so your Desk's version stays. Your files' version is below.",
  lost: "Decision 2, edited in the file.",
};
const renumbered: ConflictEntry = {
  date: "2026-11-21",
  record: "decisions.md D7",
  won: "database",
  message: "D7 from your files is now D8, because your Desk already holds that number.",
};

describe("sync-conflicts.md", () => {
  it("renders an entry with its heading, the side that won and the losing version", () => {
    expect(renderConflicts([decision])).toBe(
      [
        "# Sync conflicts",
        "",
        "## 2026-11-21 · decisions.md D2",
        "won: database",
        "",
        "A recorded decision does not change, so your Desk's version stays. Your files' version is below.",
        "",
        "```",
        "Decision 2, edited in the file.",
        "```",
        "",
      ].join("\n"),
    );
  });

  it("round-trips entries, with and without a losing version", () => {
    const entries: ConflictEntry[] = [
      decision,
      renumbered,
      { ...decision, record: "memory/customers.md", lost: "- a\n\n- b\n" },
      { ...decision, record: "plan.md P3", won: "files", lost: "" },
    ];
    const text = renderConflicts(entries);
    expect(parseConflicts(text, PATH)).toEqual({ ok: true, value: entries });
  });

  it("gives a losing text that holds a fence a longer fence", () => {
    const lost = "Before\n```\ncode\n```\nand ````four````";
    const text = renderConflicts([{ ...decision, lost }]);
    expect(text).toContain("\n`````\nBefore\n");
    expect(parseConflicts(text, PATH)).toEqual({ ok: true, value: [{ ...decision, lost }] });
  });

  it("reads an empty log and a log written with CRLF line ends", () => {
    expect(parseConflicts("# Sync conflicts\n", PATH)).toEqual({ ok: true, value: [] });
    const crlf = renderConflicts([decision]).replace(/\n/g, "\r\n");
    expect(parseConflicts(crlf, PATH)).toEqual({ ok: true, value: [decision] });
  });

  it("appends entries to the end of a log, and starts one when there is none", () => {
    expect(appendConflicts(undefined, [decision])).toBe(renderConflicts([decision]));
    const both = appendConflicts(renderConflicts([decision]), [renumbered]);
    expect(both).toBe(renderConflicts([decision, renumbered]));
    // A log the founder edited keeps its text; the new entries follow it.
    const edited = `${renderConflicts([decision])}\nA line of mine.\n`;
    expect(appendConflicts(edited, [renumbered]).startsWith(edited.trimEnd())).toBe(true);
    expect(appendConflicts(edited, [])).toBe(edited);
  });

  it("reports what it cannot read", () => {
    const issues = (text: string): string[] => {
      const result = parseConflicts(text, PATH);
      return result.ok ? [] : result.issues.map((i) => `${i.path}: ${i.message}`);
    };
    expect(issues("# Notes\n")).toEqual([
      `${PATH}: line 1: the file must start with # Sync conflicts`,
    ]);
    expect(issues("# Sync conflicts\n\n## 2026-02-30 · company.md\nwon: database\n\nM.\n")).toEqual(
      [`${PATH}: line 3: 2026-02-30 is not a real date`],
    );
    expect(issues("# Sync conflicts\n\n## 2026-11-21 · company.md\nwon: me\n\nM.\n")).toEqual([
      `${PATH}: line 4: the line after the heading must be won: database or won: files`,
    ]);
    expect(
      issues("# Sync conflicts\n\n## 2026-11-21 · company.md\nwon: files\n\nM.\n\n```\nopen\n"),
    ).toEqual([`${PATH}: line 8: the block has no closing fence`]);
  });

  it("refuses to write what it would not read back", () => {
    const bad: ConflictEntry[] = [
      { ...decision, date: "2026-13-01" },
      { ...decision, record: "" },
      { ...decision, record: "two\nlines" },
      { ...decision, record: "trailing " },
      { ...decision, message: "" },
      { ...decision, message: "one\n\ntwo" },
      { ...decision, message: "## a heading" },
      { ...decision, message: "```" },
      { ...decision, lost: "a\r\nb" },
    ];
    for (const entry of bad) expect(() => renderConflicts([entry]), entry.record).toThrow();
  });
});

describe("validateFolder and sync-conflicts.md", () => {
  it("reads upstairs/sync-conflicts.md when it is there and reports it when broken", async () => {
    const root = await mkdtemp(join(tmpdir(), "upstairs-conflicts-"));
    try {
      await cp(join(import.meta.dirname, "fixtures/lumen/upstairs"), join(root, "upstairs"), {
        recursive: true,
      });
      await writeFile(join(root, "upstairs/sync-conflicts.md"), "# Sync conflicts\n");
      expect(await validateFolder(root)).toEqual([]);
      await writeFile(join(root, "upstairs/sync-conflicts.md"), "# Notes\n");
      expect(await validateFolder(root)).toEqual([
        {
          path: "upstairs/sync-conflicts.md",
          message: "line 1: the file must start with # Sync conflicts",
        },
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
