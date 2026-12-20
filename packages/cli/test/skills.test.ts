import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import {
  lstat,
  mkdir,
  readdir,
  readFile,
  readlink,
  rm,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { parseAgent, parseCompany, parseFrontmatter, parsePlan } from "@upstairs/core";
import { ROLES } from "@upstairs/templates";
import { afterEach, describe, expect, it } from "vitest";
import { copy } from "../src/copy.ts";
import { skillsDir } from "../src/io.ts";
import { installSkill, shippedSkills, skillState } from "../src/skills.ts";
import { tempDir, tempRepo } from "./helpers.ts";

const exec = promisify(execFile);
const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

async function track(dir: Promise<string>): Promise<string> {
  const d = await dir;
  dirs.push(d);
  return d;
}

const SETUP_SKILLS = ["upstairs-interview", "upstairs-team-builder"];
const lumen = join(import.meta.dirname, "../../core/test/fixtures/lumen/upstairs");

async function skillText(name: string): Promise<string> {
  return readFile(join(skillsDir(), name, "SKILL.md"), "utf8");
}

/** Every entry under `dir` with its bytes (files) or link target (symlinks). */
async function snapshot(dir: string, rel = ""): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const name of (await readdir(join(dir, rel))).sort()) {
    const path = rel === "" ? name : `${rel}/${name}`;
    const info = await lstat(join(dir, path));
    if (info.isSymbolicLink()) out[path] = `-> ${await readlink(join(dir, path))}`;
    else if (info.isDirectory())
      Object.assign(out, { [`${path}/`]: "" }, await snapshot(dir, path));
    else out[path] = await readFile(join(dir, path), "utf8");
  }
  return out;
}

/** A skills folder with one skill `seo-brief` holding the given files. */
async function fakeSkills(files: Record<string, string>): Promise<string> {
  const from = await track(tempDir());
  for (const [rel, text] of Object.entries(files)) {
    const path = join(from, "seo-brief", rel);
    await mkdir(join(path, ".."), { recursive: true });
    await writeFile(path, text);
  }
  return from;
}

const SKILL = "---\nname: seo-brief\n---\nBody\n";

/** The fenced block under the heading "Example: `<file>`". */
function example(text: string, file: string): string {
  const heading = `Example: \`${file}\``;
  const start = text.indexOf(heading);
  expect(start, `no heading ${heading}`).toBeGreaterThan(-1);
  const match = /\n```text\n([\s\S]*?\n)```\n/.exec(text.slice(start));
  expect(match, `no text fence after ${heading}`).not.toBeNull();
  return match?.[1] ?? "";
}

describe("installSkill", () => {
  it("installs a skill without its evals", async () => {
    const root = await track(tempRepo());
    // A source skill with an evals folder of its own, so the test holds where the source skills
    // ship without evals (the npm package and the public repository).
    const from = await track(tempDir());
    await mkdir(join(from, "writing-rules", "evals"), { recursive: true });
    await writeFile(join(from, "writing-rules", "SKILL.md"), await skillText("writing-rules"));
    await writeFile(join(from, "writing-rules", "evals", "cases.yaml"), "cases: []\n");
    expect(await installSkill(root, "writing-rules", from)).toBe("installed");
    const target = join(root, ".agents", "skills", "writing-rules");
    expect(await readFile(join(target, "SKILL.md"), "utf8")).toBe(await skillText("writing-rules"));
    expect(existsSync(join(target, "evals"))).toBe(false);
  });

  it("is idempotent", async () => {
    const root = await track(tempRepo());
    expect(await installSkill(root, "writing-rules")).toBe("installed");
    expect(await installSkill(root, "writing-rules")).toBe("unchanged");
  });

  it("reports a skill that is not shipped", async () => {
    const root = await track(tempRepo());
    // A name upstairs never ships.
    expect(await installSkill(root, "unshipped-skill")).toBe("missing");
    expect(existsSync(join(root, ".agents"))).toBe(false);
  });

  it("refuses a name that is not a slug", async () => {
    const root = await track(tempRepo());
    await mkdir(join(root, "app"));
    expect(await installSkill(join(root, "app"), "../writing-rules")).toBe("missing");
    expect(await installSkill(root, "Writing-Rules")).toBe("missing");
    expect(await installSkill(root, "")).toBe("missing");
    expect(existsSync(join(root, ".agents"))).toBe(false);
  });

  it("restores an edited skill file and leaves other files alone", async () => {
    const root = await track(tempRepo());
    await installSkill(root, "writing-rules");
    const target = join(root, ".agents", "skills", "writing-rules");
    await writeFile(join(target, "SKILL.md"), "edited by hand\n");
    await writeFile(join(target, "notes.md"), "mine\n");
    expect(await installSkill(root, "writing-rules")).toBe("installed");
    expect(await readFile(join(target, "SKILL.md"), "utf8")).toBe(await skillText("writing-rules"));
    expect(await readFile(join(target, "notes.md"), "utf8")).toBe("mine\n");
  });

  it("copies nested files from another skills folder and skips evals", async () => {
    const from = await track(tempDir());
    const root = await track(tempRepo());
    const skill = join(from, "seo-brief");
    await mkdir(join(skill, "evals"), { recursive: true });
    await mkdir(join(skill, "references", "evals"), { recursive: true });
    await writeFile(join(skill, "SKILL.md"), "---\nname: seo-brief\n---\nBody\n");
    await writeFile(join(skill, "evals", "cases.yaml"), "cases: []\n");
    await writeFile(join(skill, "references", "terms.md"), "Terms\n");
    await writeFile(join(skill, "references", "evals", "keep.md"), "Kept\n");
    await writeFile(join(skill, ".DS_Store"), "x");
    expect(await installSkill(root, "seo-brief", from)).toBe("installed");
    const target = join(root, ".agents", "skills", "seo-brief");
    expect((await readdir(target)).sort()).toEqual([".upstairs", "SKILL.md", "references"]);
    expect(await readFile(join(target, "references", "terms.md"), "utf8")).toBe("Terms\n");
    expect(await readFile(join(target, "references", "evals", "keep.md"), "utf8")).toBe("Kept\n");
    expect(await installSkill(root, "seo-brief", from)).toBe("unchanged");
  });

  it("treats a folder without SKILL.md as missing", async () => {
    const from = await track(tempDir());
    const root = await track(tempRepo());
    await mkdir(join(from, "draft"));
    await writeFile(join(from, "draft", "README.md"), "Not a skill\n");
    expect(await installSkill(root, "draft", from)).toBe("missing");
    expect(await installSkill(root, "draft", join(from, "nowhere"))).toBe("missing");
    expect(existsSync(join(root, ".agents"))).toBe(false);
  });

  it("writes a sidecar that lists the installed files", async () => {
    const from = await fakeSkills({ "SKILL.md": SKILL, "references/terms.md": "Terms\n" });
    const root = await track(tempRepo());
    expect(await installSkill(root, "seo-brief", from)).toBe("installed");
    const sidecar = await readFile(join(root, ".agents/skills/seo-brief/.upstairs"), "utf8");
    expect(JSON.parse(sidecar)).toEqual({
      skill: "seo-brief",
      files: ["SKILL.md", "references/terms.md"],
    });
    expect(await installSkill(root, "seo-brief", from)).toBe("unchanged");
  });

  it("leaves a founder-written skill folder alone", async () => {
    const root = await track(tempRepo());
    const target = join(root, ".agents", "skills", "writing-rules");
    await mkdir(target, { recursive: true });
    await writeFile(join(target, "SKILL.md"), "---\nname: writing-rules\n---\nOurs\n");
    await writeFile(join(target, "notes.md"), "mine\n");
    const before = await snapshot(root);
    expect(await installSkill(root, "writing-rules")).toBe("skipped");
    expect(await installSkill(root, "writing-rules")).toBe("skipped");
    expect(await snapshot(root)).toEqual(before);
  });

  it("leaves a folder alone when its sidecar is not ours", async () => {
    const from = await fakeSkills({ "SKILL.md": SKILL });
    const sidecars = [
      "not json",
      JSON.stringify({ skill: "writing-rules", files: ["SKILL.md"] }),
      JSON.stringify({ skill: "seo-brief" }),
      JSON.stringify({ skill: "seo-brief", files: ["SKILL.md"], extra: true }),
      JSON.stringify({ skill: "seo-brief", files: [1] }),
      JSON.stringify({ skill: "seo-brief", files: ["../../../outside.md"] }),
      JSON.stringify({ skill: "seo-brief", files: ["/etc/hosts"] }),
      JSON.stringify({ skill: "seo-brief", files: [".upstairs"] }),
      JSON.stringify(["SKILL.md"]),
      "null",
      JSON.stringify("seo-brief"),
    ];
    for (const text of sidecars) {
      const root = await track(tempRepo());
      const target = join(root, ".agents", "skills", "seo-brief");
      await mkdir(target, { recursive: true });
      await writeFile(join(target, "SKILL.md"), "Ours\n");
      await writeFile(join(target, ".upstairs"), text);
      await writeFile(join(root, "outside.md"), "keep\n");
      const before = await snapshot(root);
      expect(await installSkill(root, "seo-brief", from), text).toBe("skipped");
      expect(await snapshot(root), text).toEqual(before);
    }
  });

  it("does not write through a symlinked skill folder", async () => {
    const root = await track(tempRepo());
    const outside = await track(tempDir());
    await writeFile(join(outside, "SKILL.md"), "Founder text\n");
    await mkdir(join(root, ".agents", "skills"), { recursive: true });
    await symlink(outside, join(root, ".agents", "skills", "writing-rules"));
    expect(await installSkill(root, "writing-rules")).toBe("skipped");
    expect(await snapshot(outside)).toEqual({ "SKILL.md": "Founder text\n" });
  });

  it("does not write through a symlinked .agents or .agents/skills", async () => {
    for (const link of [".agents", ".agents/skills"]) {
      const root = await track(tempRepo());
      const outside = await track(tempDir());
      await mkdir(join(root, link, ".."), { recursive: true });
      await symlink(outside, join(root, link));
      expect(await installSkill(root, "writing-rules"), link).toBe("skipped");
      expect(await snapshot(outside), link).toEqual({});
    }
  });

  it("does not write through a symlink inside a folder it owns", async () => {
    const from = await fakeSkills({ "SKILL.md": SKILL, "references/terms.md": "Terms\n" });
    for (const link of ["SKILL.md", "references"]) {
      const root = await track(tempRepo());
      const outside = await track(tempDir());
      expect(await installSkill(root, "seo-brief", from)).toBe("installed");
      const target = join(root, ".agents", "skills", "seo-brief");
      await writeFile(join(outside, "SKILL.md"), "Founder text\n");
      await writeFile(join(outside, "terms.md"), "Founder terms\n");
      await rm(join(target, link), { recursive: true });
      await symlink(join(outside, link), join(target, link));
      const before = await snapshot(root);
      expect(await installSkill(root, "seo-brief", from), link).toBe("skipped");
      expect(await snapshot(root), link).toEqual(before);
      expect(await snapshot(outside), link).toEqual({
        "SKILL.md": "Founder text\n",
        "terms.md": "Founder terms\n",
      });
    }
  });

  it("leaves a skill path that is a file alone", async () => {
    for (const path of [".agents", ".agents/skills", ".agents/skills/writing-rules"]) {
      const root = await track(tempRepo());
      await mkdir(join(root, path, ".."), { recursive: true });
      await writeFile(join(root, path), "a file\n");
      const before = await snapshot(root);
      expect(await installSkill(root, "writing-rules"), path).toBe("skipped");
      expect(await snapshot(root), path).toEqual(before);
    }
  });

  it("deletes files that an older version of the skill shipped", async () => {
    const from = await fakeSkills({
      "SKILL.md": SKILL,
      "references/old.md": "Old\n",
      "references/terms.md": "Terms\n",
      "scripts/run.md": "Run\n",
    });
    const root = await track(tempRepo());
    expect(await installSkill(root, "seo-brief", from)).toBe("installed");
    const target = join(root, ".agents", "skills", "seo-brief");
    await writeFile(join(target, "notes.md"), "mine\n");
    await unlink(join(from, "seo-brief", "references", "old.md"));
    await rm(join(from, "seo-brief", "scripts"), { recursive: true });
    expect(await installSkill(root, "seo-brief", from)).toBe("installed");
    expect(await snapshot(target)).toEqual({
      ".upstairs": `${JSON.stringify({ skill: "seo-brief", files: ["SKILL.md", "references/terms.md"] }, null, 2)}\n`,
      "SKILL.md": SKILL,
      "notes.md": "mine\n",
      "references/": "",
      "references/terms.md": "Terms\n",
    });
    expect(await installSkill(root, "seo-brief", from)).toBe("unchanged");
  });

  it("names a folder it left alone", () => {
    expect(copy.leftAlone(".agents/skills/writing-rules")).toBe(
      "Left .agents/skills/writing-rules alone: it was not written by upstairs.",
    );
  });
});

describe("installSkill into .claude/skills", () => {
  it("installs, updates and keeps the same sidecar as in .agents/skills", async () => {
    const from = await fakeSkills({ "SKILL.md": SKILL, "references/terms.md": "Terms\n" });
    const root = await track(tempRepo());
    expect(await installSkill(root, "seo-brief", from, ".claude/skills")).toBe("installed");
    expect(existsSync(join(root, ".agents"))).toBe(false);
    const target = join(root, ".claude/skills/seo-brief");
    expect(await readFile(join(target, "SKILL.md"), "utf8")).toBe(SKILL);
    expect(JSON.parse(await readFile(join(target, ".upstairs"), "utf8"))).toEqual({
      skill: "seo-brief",
      files: ["SKILL.md", "references/terms.md"],
    });
    expect(await installSkill(root, "seo-brief", from, ".claude/skills")).toBe("unchanged");
    expect(await skillState(root, "seo-brief", ".claude/skills")).toEqual({
      kind: "installed",
      owned: true,
    });
    expect(await skillState(root, "seo-brief")).toEqual({ kind: "absent" });

    await writeFile(join(target, "SKILL.md"), "edited\n");
    expect(await installSkill(root, "seo-brief", from, ".claude/skills")).toBe("installed");
    expect(await readFile(join(target, "SKILL.md"), "utf8")).toBe(SKILL);
  });

  it("leaves a founder's skill folder alone", async () => {
    const root = await track(tempRepo());
    const target = join(root, ".claude/skills/writing-rules");
    await mkdir(target, { recursive: true });
    await writeFile(join(target, "SKILL.md"), "Ours\n");
    const before = await snapshot(root);
    expect(await installSkill(root, "writing-rules", undefined, ".claude/skills")).toBe("skipped");
    expect(await snapshot(root)).toEqual(before);
    expect(await skillState(root, "writing-rules", ".claude/skills")).toEqual({
      kind: "installed",
      owned: false,
    });
    await unlink(join(target, "SKILL.md"));
    expect(await skillState(root, "writing-rules", ".claude/skills")).toEqual({ kind: "theirs" });
  });

  it("does not write through a symlinked .claude, .claude/skills or skill folder", async () => {
    for (const link of [".claude", ".claude/skills", ".claude/skills/writing-rules"]) {
      const root = await track(tempRepo());
      const outside = await track(tempDir());
      await mkdir(join(root, link, ".."), { recursive: true });
      await symlink(outside, join(root, link));
      expect(await installSkill(root, "writing-rules", undefined, ".claude/skills"), link).toBe(
        "skipped",
      );
      expect(await snapshot(outside), link).toEqual({});
    }
  });

  it("gives skillState the blocked path for a symlink or a non-folder on the way", async () => {
    for (const dir of [".agents/skills", ".claude/skills"] as const) {
      const [top = ""] = dir.split("/");
      for (const at of [top, dir, `${dir}/writing-rules`]) {
        const root = await track(tempRepo());
        const outside = await track(tempDir());
        await mkdir(join(root, at, ".."), { recursive: true });
        await symlink(outside, join(root, at));
        expect(await skillState(root, "writing-rules", dir), at).toEqual({
          kind: "blocked",
          path: at,
          link: true,
        });
        await unlink(join(root, at));
        await writeFile(join(root, at), "a file\n");
        expect(await skillState(root, "writing-rules", dir), at).toEqual({
          kind: "blocked",
          path: at,
          link: false,
        });
      }
    }
  });

  it("counts a skill behind a symlink that has SKILL.md as installed by someone else", async () => {
    const root = await track(tempRepo());
    const outside = await track(tempDir());
    await mkdir(join(outside, "skills/writing-rules"), { recursive: true });
    await writeFile(join(outside, "skills/writing-rules/SKILL.md"), "Ours\n");
    await symlink(outside, join(root, ".claude"));
    expect(await skillState(root, "writing-rules", ".claude/skills")).toEqual({
      kind: "installed",
      owned: false,
    });
  });
});

describe("shippedSkills", () => {
  it("ships both setup skills", async () => {
    const names = await shippedSkills();
    for (const name of [...SETUP_SKILLS, "writing-rules"]) expect(names).toContain(name);
  });

  it("lists only folders with a SKILL.md, sorted", async () => {
    const from = await track(tempDir());
    for (const name of ["zeta", "alpha", "draft", ".hidden"]) await mkdir(join(from, name));
    for (const name of ["zeta", "alpha", ".hidden"]) {
      await writeFile(join(from, name, "SKILL.md"), "---\nname: x\n---\n");
    }
    await writeFile(join(from, "loose.md"), "x");
    expect(await shippedSkills(from)).toEqual(["alpha", "zeta"]);
    expect(await shippedSkills(join(from, "nowhere"))).toEqual([]);
  });
});

describe("the setup skills", () => {
  it("setup skills have valid frontmatter", async () => {
    for (const name of SETUP_SKILLS) {
      const text = await skillText(name);
      const parsed = parseFrontmatter(text, `${name}/SKILL.md`);
      expect(parsed.ok, name).toBe(true);
      if (!parsed.ok) continue;
      const data = parsed.value.data as Record<string, unknown>;
      expect(Object.keys(data).sort()).toEqual(["description", "license", "metadata", "name"]);
      expect(data.metadata).toEqual({ version: "1.0.0" });
      expect(data.name).toBe(name);
      expect(typeof data.description).toBe("string");
      expect(String(data.description).trim()).not.toBe("");
      expect(data.license).toBe("MIT");
      expect(text, name).not.toContain("—");
      expect(text, name).not.toMatch(/\b(just|really|simply)\b/i);
    }
  });

  it("interview examples parse", async () => {
    const text = await skillText("upstairs-interview");
    const company = example(text, "upstairs/company.md");
    const plan = example(text, "upstairs/plan.md");
    const parsedCompany = parseCompany(company, "upstairs/company.md");
    expect(parsedCompany.ok ? [] : parsedCompany.issues).toEqual([]);
    const parsedPlan = parsePlan(plan, "upstairs/plan.md");
    expect(parsedPlan.ok ? [] : parsedPlan.issues).toEqual([]);
    // The examples are the canonical Lumen fixtures, so they stay in the P1 format.
    expect(company).toBe(await readFile(join(lumen, "company.md"), "utf8"));
    expect(plan).toBe(await readFile(join(lumen, "plan.md"), "utf8"));
  });

  it("interview keeps the team on plan updates", async () => {
    const text = await skillText("upstairs-interview");
    const start = text.indexOf("## Field rules for upstairs/plan.md");
    const rules = text.slice(start, text.indexOf("### Example: `upstairs/plan.md`", start));
    expect(start).toBeGreaterThan(-1);
    // No rule drops agent or done without a condition.
    expect(text).not.toContain("Leave out `agent` in every item");
    expect(text).not.toContain("The team does not exist yet");
    expect(text).not.toContain("`done: false`.");
    expect(text).not.toContain("Leave `agent` out in your file.");
    // In update mode, kept items keep agent (when its file exists) and done.
    expect(rules).toContain(
      "When you update an existing plan, keep `done` as it is on every item the founder keeps.",
    );
    expect(rules).toContain(
      "When you update an existing plan, keep `agent` on every item the founder keeps, as long as `upstairs/agents/<agent>.md` exists.",
    );
    expect(rules).toContain("`done`: `false` on a new item.");
    expect(rules).toContain("`agent`: leave it out on a new item");
  });

  it("interview gives this week's Monday on a weekday and the coming Monday at the weekend", async () => {
    const text = await skillText("upstairs-interview");
    const rule = text.slice(text.indexOf("- `week_start`:"));
    expect(rule).toContain("On Saturday or Sunday it is the coming Monday");
    const match = /```sh\n\s*node -e "([^"\n]+)"\n\s*```/.exec(rule);
    expect(match, "no node -e one-liner after week_start").not.toBeNull();
    const code = match?.[1] ?? "";
    // Stands in for the clock: `new Date()` and `Date.now()` give UPSTAIRS_TEST_NOW,
    // read as local time in TZ.
    const clock = `data:text/javascript,${encodeURIComponent(
      "const R=Date;const T=R.parse(process.env.UPSTAIRS_TEST_NOW);" +
        "globalThis.Date=class extends R{constructor(...a){if(a.length===0)super(T);else super(...a)}static now(){return T}};",
    )}`;
    const cases: [string, string, string][] = [
      ["Europe/Zurich", "2026-11-09T00:10:00", "2026-11-09"], // Monday
      ["Europe/Zurich", "2026-11-11T09:00:00", "2026-11-09"], // Wednesday
      ["Europe/Zurich", "2026-11-13T23:50:00", "2026-11-09"], // Friday night
      ["Europe/Zurich", "2026-11-14T08:00:00", "2026-11-16"], // Saturday
      ["Europe/Zurich", "2026-11-15T23:30:00", "2026-11-16"], // Sunday night
      ["America/Los_Angeles", "2026-11-15T16:00:00", "2026-11-16"], // Sunday afternoon
      ["Asia/Tokyo", "2026-11-14T00:30:00", "2026-11-16"], // Saturday just after midnight
    ];
    for (const [tz, now, monday] of cases) {
      const { stdout } = await exec(process.execPath, ["--import", clock, "-e", code], {
        env: { TZ: tz, UPSTAIRS_TEST_NOW: now },
      });
      expect(stdout.trim(), `${tz} ${now}`).toBe(monday);
    }
  });

  it("both skills follow doctor's lines and leave team accept and remove to the founder", async () => {
    for (const name of SETUP_SKILLS) {
      const text = await skillText(name);
      expect(text, name).toContain(
        'A line that names `npx upstairs team accept` or `npx upstairs team remove`, or that starts with "Ask the founder": ask the founder as the line says. Run a command it names only after the founder answers in this conversation.',
      );
      expect(text, name).toContain(
        "A line that names `npx upstairs team apply`: run `npx upstairs team apply`. Never edit a generated file by hand.",
      );
      expect(text, name).not.toContain("A line that says a generated file is out of date");
    }
  });

  it("both skills send a broken AGENTS.md section to the founder, never to team apply", async () => {
    const opening = "AGENTS.md has a broken upstairs section";
    // The skills quote how the doctor line starts; the line itself also names team apply.
    expect(copy.brokenSection.startsWith(`${opening}.`)).toBe(true);
    expect(copy.brokenSection).toContain("npx upstairs team apply");
    const rule = `A line that starts with "${opening}": tell the founder what the line says. Leave \`AGENTS.md\` as it is and do not run \`npx upstairs team apply\` for this line; the founder fixes the section.`;
    for (const name of SETUP_SKILLS) {
      const text = await skillText(name);
      expect(text, name).toContain(rule);
      // The first rule that fits wins, so this rule comes before the team apply rule.
      const apply = text.indexOf("A line that names `npx upstairs team apply`: run");
      expect(apply, name).toBeGreaterThan(-1);
      expect(text.indexOf(rule), name).toBeLessThan(apply);
    }
  });

  it("both skills stop after three rounds of doctor fixes", async () => {
    for (const name of SETUP_SKILLS) {
      const text = await skillText(name);
      expect(text, name).toContain("with the first rule that fits, then run it again.");
      expect(text, name).toContain(
        "When the same issue comes back after three rounds, stop and show the founder the remaining lines.",
      );
    }
  });

  it("gives a skill folder without SKILL.md a doctor line that asks the founder first", () => {
    // Rule 1 of the doctor rules fits a line that starts with "Ask the founder",
    // so the coding agent asks before it runs the team apply the line names.
    expect(copy.doctor.notOwnedNoSkill("seo-brief", ".agents/skills")).toMatch(
      /^Ask the founder to remove `\.agents\/skills\/seo-brief`/,
    );
    expect(copy.doctor.notOwnedNoSkill("seo-brief", ".claude/skills")).toMatch(
      /^Ask the founder to remove `\.claude\/skills\/seo-brief`/,
    );
    // The CLAUDE.local.md line starts with "Ask the founder" too, so the same
    // rule fits: upstairs never writes that file, and team apply cannot fix it.
    expect(copy.doctor.localOnly).toMatch(
      /^Ask the founder to add the line @AGENTS\.md to the top of CLAUDE\.local\.md: /,
    );
  });

  it("team-builder example parses", async () => {
    const text = await skillText("upstairs-team-builder");
    const path = "upstairs/proposal/content-writer.md";
    const parsed = parseAgent(example(text, path), path);
    expect(parsed.ok ? [] : parsed.issues).toEqual([]);
    if (!parsed.ok) return;
    expect(parsed.value.metric.source).toBe("tasks");
    expect(parsed.value.goal).toMatch(/\d/);
  });

  it("team-builder example keeps the template's limits", async () => {
    const text = await skillText("upstairs-team-builder");
    const path = "upstairs/proposal/content-writer.md";
    const parsed = parseAgent(example(text, path), path);
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
    const template = ROLES.find((r) => r.id === "content-writer");
    expect(template?.job).toContain("uses only the facts you give it and leaves publishing to you");
    expect(parsed.value.job).toContain(
      "uses only the facts you give it and leaves publishing to you",
    );
    expect(text).not.toContain("cites the source");
  });

  it("team-builder counts what the agent produces and never what the founder shares", async () => {
    const text = await skillText("upstairs-team-builder");
    const rule = text.split("\n").find((l) => l.startsWith("5. `goal`:")) ?? "";
    expect(rule).not.toContain("with a number");
    expect(rule).toContain('write "every');
    expect(rule).toContain("you share this week");
    expect(rule).toContain("ready for you to publish");
    expect(rule).toContain("ready for you to merge");
    expect(rule).toContain("`hours_per_week`");
  });

  it("team-builder writes nothing without the company files when the founder is absent", async () => {
    const text = await skillText("upstairs-team-builder");
    const line =
      "Nothing is proposed yet. The team needs upstairs/company.md and upstairs/plan.md, so the founder runs the upstairs-interview skill first.";
    const step1 = text.split("\n").find((l) => l.startsWith("1. Find the project root")) ?? "";
    expect(step1).toContain(line);
    expect(step1).toContain("run no interview yourself");
    const rule4 = text.split("\n").find((l) => l.startsWith("4. When the founder is not")) ?? "";
    expect(rule4).toContain("stop at step 1");
  });

  it("team-builder example keeps the role id that propose writes", async () => {
    const text = await skillText("upstairs-team-builder");
    const path = "upstairs/proposal/content-writer.md";
    const parsed = parseAgent(example(text, path), path);
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
    expect(ROLES.map((r) => r.id)).toContain(parsed.value.role);
    expect(parsed.value.role).toBe(parsed.value.slug);
    // The fitted example keeps the skills that propose writes for its role.
    expect(parsed.value.skills).toEqual(ROLES.find((r) => r.id === parsed.value.role)?.skills);
    expect(text).toContain("`role` is the template id that propose wrote; keep it as it is.");
  });
});
