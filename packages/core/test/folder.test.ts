import {
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  loadFolder,
  MISSING_FILE,
  parseRuns,
  saveFolder,
  validateFolder,
  writeFolderFile,
  type CompanyFolder,
  type Run,
} from "../src/index.ts";

const fixture = new URL("./fixtures/lumen/", import.meta.url).pathname;
const runsFixture = new URL("./fixtures/runs.md", import.meta.url).pathname;

function parseRunsOrThrow(text: string): Run[] {
  const result = parseRuns(text, "upstairs/runs.md");
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return result.value;
}

let dirs: string[] = [];
async function temp(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "upstairs-folder-"));
  dirs.push(dir);
  return dir;
}
async function copyFixture(): Promise<string> {
  const root = await temp();
  await cp(fixture, root, { recursive: true });
  return root;
}
async function files(dir: string, prefix = ""): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const rel = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) out.push(...(await files(join(dir, entry.name), rel)));
    else out.push(rel);
  }
  return out.sort();
}

beforeEach(() => {
  dirs = [];
});
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })));
});

describe("folder", () => {
  it("loads the Lumen fixture without issues", async () => {
    const root = await copyFixture();
    expect(await validateFolder(root)).toEqual([]);
    const { folder } = await loadFolder(root);
    expect(folder.agents?.map((a) => a.slug)).toEqual(["juno"]);
    expect(folder.plan?.items).toHaveLength(2);
  });

  it("round-trips the whole folder", async () => {
    const root = await copyFixture();
    const { folder, issues } = await loadFolder(root);
    expect(issues).toEqual([]);
    const second = await temp();
    await saveFolder(second, folder as CompanyFolder);
    const names = await files(join(fixture, "upstairs"));
    expect(await files(join(second, "upstairs"))).toEqual(names);
    for (const name of names) {
      expect(await readFile(join(second, "upstairs", name), "utf8")).toBe(
        await readFile(join(fixture, "upstairs", name), "utf8"),
      );
    }
  });

  it("writes only the files whose text changed", async () => {
    const root = await copyFixture();
    const base = join(root, "upstairs");
    const old = new Date("2020-01-01T00:00:00Z");
    const names = await files(base);
    for (const name of names) await utimes(join(base, name), old, old);
    const { folder } = await loadFolder(root);
    const full = folder as CompanyFolder;
    await saveFolder(root, { ...full, company: { ...full.company, voice: "Warm" } });
    const changed: string[] = [];
    for (const name of names) {
      if ((await stat(join(base, name))).mtime.getTime() !== old.getTime()) changed.push(name);
    }
    expect(changed).toEqual(["company.md"]);
  });

  it("keeps loading when one file is broken", async () => {
    const root = await copyFixture();
    const path = join(root, "upstairs/agents/juno.md");
    await writeFile(path, (await readFile(path, "utf8")).replace("room: growth", "room: attic"));
    const { folder, issues } = await loadFolder(root);
    expect(folder.company).toBeDefined();
    expect(folder.plan).toBeDefined();
    expect(issues.map((i) => i.path)).toEqual(["upstairs/agents/juno.md"]);
  });

  it("needs company.md and plan.md, each missing one named by MISSING_FILE", async () => {
    const root = await temp();
    await mkdir(join(root, "upstairs"));
    expect(MISSING_FILE).toBe("file is missing");
    expect(await validateFolder(root)).toEqual([
      { path: "upstairs/company.md", message: MISSING_FILE },
      { path: "upstairs/plan.md", message: MISSING_FILE },
    ]);
  });

  it("accepts missing optional files", async () => {
    const root = await copyFixture();
    const base = join(root, "upstairs");
    for (const name of ["decisions.md", "parked.md", "desk.md"]) {
      await rm(join(base, name));
    }
    await rm(join(base, "memory"), { recursive: true });
    await rm(join(base, "agents"), { recursive: true });
    await writeFile(
      join(base, "plan.md"),
      "---\nweek_start: 2026-11-09\nquarter_goal: x\nitems: []\n---\n",
    );
    expect(await validateFolder(root)).toEqual([]);
    const { folder } = await loadFolder(root);
    expect(folder.decisions).toEqual([]);
    expect(folder.parked).toEqual([]);
    expect(folder.desk).toEqual([]);
    expect(folder.memory).toEqual([]);
    expect(folder.agents).toEqual([]);
  });

  it("loads runs.md as an optional file", async () => {
    const root = await copyFixture();
    const missing = await loadFolder(root);
    expect(missing.folder.runs).toEqual([]);
    expect(missing.issues).toEqual([]);
    await writeFile(join(root, "upstairs/runs.md"), await readFile(runsFixture, "utf8"));
    const loaded = await loadFolder(root);
    expect(loaded.folder.runs).toHaveLength(1);
    await writeFile(join(root, "upstairs/runs.md"), "# Runs\n\n## nope\n");
    const broken = await loadFolder(root);
    expect(broken.folder.runs).toBeUndefined();
    expect(broken.issues.map((i) => i.path)).toEqual(["upstairs/runs.md"]);
  });

  it("writes runs.md only when needed", async () => {
    const root = await copyFixture();
    const { folder } = await loadFolder(root);
    const full = folder as CompanyFolder;
    const second = await temp();
    await saveFolder(second, full);
    expect(await files(join(second, "upstairs"))).not.toContain("runs.md");
    const third = await temp();
    await saveFolder(third, {
      ...full,
      runs: parseRunsOrThrow(await readFile(runsFixture, "utf8")),
    });
    expect(await files(join(third, "upstairs"))).toContain("runs.md");
    // An existing file is kept in step even when the list is empty.
    await saveFolder(third, { ...full, runs: [] });
    expect(await readFile(join(third, "upstairs/runs.md"), "utf8")).toBe("# Runs\n");
  });

  it("checks plan items point at real agents", async () => {
    const root = await copyFixture();
    const path = join(root, "upstairs/plan.md");
    const text = await readFile(path, "utf8");
    await writeFile(path, text.replace("agent: juno", "agent: nova"));
    expect(await validateFolder(root)).toEqual([
      { path: "upstairs/plan.md", message: "P1: agent nova has no file in upstairs/agents" },
    ]);
  });

  it("checks desk cards point at real plan items", async () => {
    const root = await copyFixture();
    const path = join(root, "upstairs/desk.md");
    const text = await readFile(path, "utf8");
    await writeFile(path, text.replace("plan_item: P1", "plan_item: P9"));
    expect(await validateFolder(root)).toEqual([
      { path: "upstairs/desk.md", message: "G07: plan item P9 is not in plan.md" },
    ]);
  });

  it.each(["done", "dismissed"])(
    "leaves a %s card alone when its plan item went with the last week",
    async (status) => {
      const root = await copyFixture();
      const path = join(root, "upstairs/desk.md");
      const text = await readFile(path, "utf8");
      const closed = text
        .replace("plan_item: P1", "plan_item: P9")
        .replace("status: open", `status: ${status}`);
      expect(closed).toContain(`status: ${status}`);
      await writeFile(path, closed);
      expect(await validateFolder(root)).toEqual([]);
    },
  );

  it("finds an open card's plan item in a kept week too (`upstairs week new`)", async () => {
    const root = await copyFixture();
    const path = join(root, "upstairs/plan.md");
    const text = await readFile(path, "utf8");
    // P1 was done in the week that went; its review card G07 is still open.
    await mkdir(join(root, "upstairs/weeks"));
    await writeFile(join(root, "upstairs/weeks/2026-11-09.md"), text);
    await writeFile(join(root, "upstairs/weeks/notes.md"), "no plan\n");
    const items = text.indexOf("items:\n");
    const end = text.indexOf("---\n", items);
    const next = text.slice(0, items) + text.slice(end);
    await writeFile(path, next.replace("2026-11-09", "2026-11-16"));
    expect(await validateFolder(root)).toEqual([]);

    await rm(join(root, "upstairs/weeks/2026-11-09.md"));
    expect(await validateFolder(root)).toEqual([
      { path: "upstairs/desk.md", message: "G07: plan item P1 is not in plan.md" },
    ]);
  });

  it("names a weeks/ that is a file or a link, and still checks the cards", async () => {
    const root = await copyFixture();
    const desk = join(root, "upstairs/desk.md");
    await writeFile(desk, (await readFile(desk, "utf8")).replace("plan_item: P1", "plan_item: P9"));
    const found = [
      { path: "upstairs/weeks", message: "must be a folder, not a file or a link" },
      { path: "upstairs/desk.md", message: "G07: plan item P9 is not in plan.md" },
    ];
    await writeFile(join(root, "upstairs/weeks"), "x\n");
    expect(await validateFolder(root)).toEqual(found);
    await rm(join(root, "upstairs/weeks"));
    await symlink(join(root, "upstairs/agents"), join(root, "upstairs/weeks"));
    expect(await validateFolder(root)).toEqual(found);
  });

  it("ignores files that are not Markdown", async () => {
    const root = await copyFixture();
    await writeFile(join(root, "upstairs/agents/.DS_Store"), "x");
    await writeFile(join(root, "upstairs/memory/notes.txt"), "x");
    expect(await validateFolder(root)).toEqual([]);
  });

  it("writes atomically", async () => {
    const root = await temp();
    await writeFolderFile(root, "agents/juno.md", "hello");
    expect(await readFile(join(root, "upstairs/agents/juno.md"), "utf8")).toBe("hello");
    expect((await files(root)).filter((f) => f.includes(".tmp-"))).toEqual([]);
  });

  it("refuses a path outside the upstairs folder", async () => {
    const root = await temp();
    await expect(writeFolderFile(root, "../x.md", "x")).rejects.toThrow(/outside/);
    await expect(writeFolderFile(root, "/tmp/x.md", "x")).rejects.toThrow(/outside/);
    expect(await files(root)).toEqual([]);
  });

  it("refuses an agent or memory slug that would leave the folder", async () => {
    const root = await copyFixture();
    const { folder } = await loadFolder(root);
    const full = folder as CompanyFolder;
    const second = await temp();
    const agent = { ...full.agents[0]!, slug: "../../outside" };
    await expect(saveFolder(second, { ...full, agents: [agent] })).rejects.toThrow(
      "agent slug ../../outside is not a slug",
    );
    const memory = { ...full.memory[0]!, slug: "../../outside" };
    await expect(saveFolder(second, { ...full, memory: [memory] })).rejects.toThrow(
      "memory slug ../../outside is not a slug",
    );
    expect(await files(second)).toEqual([]);
  });
});
