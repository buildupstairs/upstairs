import { cp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseDecisions } from "@upstairs/core";
import { afterEach, describe, expect, it } from "vitest";
import { copy } from "../src/copy.ts";
import { run } from "../src/main.ts";
import { makeIo, tempRepo } from "./helpers.ts";

// `npx upstairs decide --rule <file> "<text>"` (the founder's option (a), 2026-12-19, against
// decisions 429 and 151/153): the founder records a rule from a file as a company decision,
// with origin `rule`, the file as source and `confirmed: founder`. Only the founder runs it: it
// refuses without a terminal, and the agent rules say never to run it.

const LUMEN = join(import.meta.dirname, "../../core/test/fixtures/lumen/upstairs");
/** A Wednesday of Lumen's plan week. */
const NOW = new Date("2026-11-11T09:30:00Z");
const RULE = "We never send cold emails.";

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

/** A temp repo with Lumen in `upstairs/` and two rules files of the founder. */
async function lumen(): Promise<string> {
  const root = await tempRepo();
  dirs.push(root);
  await cp(LUMEN, join(root, "upstairs"), { recursive: true });
  await writeFile(join(root, "CLAUDE.md"), `# House rules\n- ${RULE}\n`);
  await mkdir(join(root, ".cursor/rules"), { recursive: true });
  await writeFile(join(root, ".cursor/rules/style.mdc"), "- Short sentences.\n");
  return root;
}

const io = (root: string, terminal = true, cwd = root) => makeIo(cwd, { now: () => NOW, terminal });

async function decisions(root: string): Promise<string> {
  return readFile(join(root, "upstairs/decisions.md"), "utf8");
}

describe("upstairs decide", () => {
  it("records the founder's rule as a decision with its file as source", async () => {
    const root = await lumen();
    const before = await decisions(root);
    const t = io(root);
    expect(await run(["decide", "--rule", "CLAUDE.md", RULE], t)).toBe(0);
    const after = await decisions(root);
    // Every entry that was there stays as it was (decision 761).
    expect(after.startsWith(before.trimEnd())).toBe(true);
    const log = parseDecisions(after, "decisions.md");
    if (!log.ok) throw new Error(JSON.stringify(log.issues));
    const added = log.value.at(-1);
    expect(added).toMatchObject({
      date: "2026-11-11",
      origin: "rule",
      source: "CLAUDE.md",
      confirmed: "founder",
      text: RULE,
    });
    expect(t.stdout).toEqual([
      copy.decide.recorded(added?.id ?? "", "CLAUDE.md"),
      copy.desk.undoHint,
    ]);
    expect(t.stderr).toEqual([]);
  });

  it("takes the file's path from the project root, from a subfolder too", async () => {
    const root = await lumen();
    expect(
      await run(
        ["decide", "--rule", "rules/style.mdc", "Short sentences."],
        io(root, true, join(root, ".cursor")),
      ),
    ).toBe(0);
    const log = parseDecisions(await decisions(root), "decisions.md");
    expect(log.ok && log.value.at(-1)?.source).toBe(".cursor/rules/style.mdc");
  });

  it("refuses without a terminal and writes nothing, so an assistant's shell cannot record it", async () => {
    const root = await lumen();
    const before = await decisions(root);
    const t = io(root, false);
    expect(await run(["decide", "--rule", "CLAUDE.md", RULE], t)).toBe(1);
    expect(t.stderr).toEqual([copy.decide.noTerminal]);
    expect(await decisions(root)).toBe(before);
  });

  it("refuses a source that is absent, a folder, a symlink or outside the project", async () => {
    const root = await lumen();
    await symlink("CLAUDE.md", join(root, "LINK.md"));
    const before = await decisions(root);
    for (const [file, line] of [
      ["NOPE.md", copy.decide.notAFile("NOPE.md")],
      [".cursor", copy.decide.notAFile(".cursor")],
      ["LINK.md", copy.decide.notAFile("LINK.md")],
      ["../outside.md", copy.decide.outside("../outside.md")],
      ["/etc/hosts", copy.decide.outside("/etc/hosts")],
    ] as const) {
      const t = io(root);
      expect(await run(["decide", "--rule", file, RULE], t), file).toBe(1);
      expect(t.stderr, file).toEqual([line]);
    }
    expect(await decisions(root)).toBe(before);
  });

  it("refuses the same rule from the same file a second time, and names the first", async () => {
    const root = await lumen();
    expect(await run(["decide", "--rule", "CLAUDE.md", RULE], io(root))).toBe(0);
    const log = parseDecisions(await decisions(root), "decisions.md");
    const first = log.ok ? log.value.at(-1)?.id : undefined;
    const before = await decisions(root);
    const t = io(root);
    expect(await run(["decide", "--rule", "./CLAUDE.md", ` ${RULE} `], t)).toBe(1);
    expect(t.stderr).toEqual([copy.decide.already(first ?? "", "CLAUDE.md")]);
    expect(await decisions(root)).toBe(before);
  });

  it("takes a rule with an apostrophe and an exclamation mark as the founder wrote it", async () => {
    const root = await lumen();
    const text = `Don't ship on Friday! Say "no" to "quick fixes" and $5 hacks.`;
    expect(await run(["decide", "--rule", "CLAUDE.md", text], io(root))).toBe(0);
    const log = parseDecisions(await decisions(root), "decisions.md");
    expect(log.ok && log.value.at(-1)?.text).toBe(text);
  });

  it("refuses an empty text or one over several lines", async () => {
    const root = await lumen();
    for (const text of ["", "   ", "Line one.\nLine two."]) {
      const t = io(root);
      expect(await run(["decide", "--rule", "CLAUDE.md", text], t), JSON.stringify(text)).toBe(1);
      expect(t.stderr).toEqual([copy.decide.oneLine]);
    }
  });

  it("prints its usage for missing or unknown arguments", async () => {
    const root = await lumen();
    for (const args of [
      [],
      ["--rule"],
      ["--rule", "CLAUDE.md"],
      ["CLAUDE.md", RULE],
      ["--rule", "CLAUDE.md", RULE, "extra"],
      ["--founder", "x", "y"],
    ]) {
      const t = io(root);
      expect(await run(["decide", ...args], t), args.join(" ")).toBe(2);
      expect(t.stderr.at(-1)).toBe(copy.decide.usage);
    }
    const help = io(root);
    expect(await run(["decide", "--help"], help)).toBe(0);
    expect(help.stdout).toEqual([copy.decide.usage]);
  });

  it("is taken back by desk undo while it has not reached the Desk", async () => {
    const root = await lumen();
    const before = await decisions(root);
    expect(await run(["decide", "--rule", "CLAUDE.md", RULE], io(root))).toBe(0);
    const t = io(root);
    expect(await run(["desk", "undo"], t)).toBe(0);
    expect(await decisions(root)).toBe(before);
  });

  it("is in the help, and the agent rules tell assistants never to run it", async () => {
    const help = io(await lumen());
    expect(await run(["--help"], help)).toBe(0);
    expect(help.stdout.some((l) => l.includes("decide --rule"))).toBe(true);
    const root = await tempRepo();
    dirs.push(root);
    expect(await run(["init"], io(root))).toBe(0);
    // Before the interview, the short section; after the team, the full rules.
    expect(await readFile(join(root, "AGENTS.md"), "utf8")).toContain(
      "never run `upstairs decide` or `upstairs done`; only the founder records decisions and marks items as done.",
    );
    const team = await lumen();
    expect(await run(["team", "apply"], io(team))).toBe(0);
    expect(await readFile(join(team, "AGENTS.md"), "utf8")).toContain(
      "Never run `upstairs desk choose`, `upstairs decide`, `upstairs done` or `upstairs week new`; the founder runs them.",
    );
  });
});
