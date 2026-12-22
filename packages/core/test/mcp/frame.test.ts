import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  expectTypeOf,
  it,
  vi,
  type MockInstance,
} from "vitest";
import { z } from "zod";
import {
  LOCK_FILE,
  type Company,
  type DeskCard,
  type Issue,
  type Plan,
  type Run,
} from "../../src/index.ts";
import { fill } from "../../src/mcp/messages.ts";
import {
  defineTool,
  FolderStore,
  MemoryStore,
  ToolFailure,
  type Change,
  type CompanyState,
  type CompanyStore,
  type Need,
  type ToolContext,
} from "../../src/mcp/index.ts";
import { lumenFolder, lumenState, removeLumenFolders, testContext } from "./helpers.ts";

// The texts are copied here on purpose: a change to one shows in two places.
const NOT_SET_UP = {
  code: "not_set_up",
  message: "This project has no company in upstairs/ yet.",
  fix: "Tell the founder to run npx upstairs init and then the upstairs-interview skill with their coding agent.",
};
const ERROR = {
  code: "error",
  message: "Upstairs could not complete this call.",
  fix: "Try once more. If it fails again, tell the founder that Upstairs is not reachable right now and continue without it.",
};
const brokenFix = (path: string): string =>
  `Tell the founder that ${path} needs a fix; npx upstairs doctor shows it. Continue without Upstairs for this step.`;

const input = z.object({
  title: z.string().trim().min(3).max(120),
  agent: z.string().max(60).optional(),
  options: z
    .array(z.object({ label: z.string().min(2).max(60), effect: z.string().max(240).optional() }))
    .max(3)
    .optional(),
});

/** A tool body as later tasks write one, with the state typed as CompanyState. */
type Body = (
  got: z.output<typeof input>,
  ctx: ToolContext,
  state: CompanyState,
) => Promise<{ message: string } & Record<string, unknown>>;

const echo: Body = async (got) => ({ message: "Done.", got });

function testTool(over: { needs?: Need[]; fixes?: Record<string, string>; run?: Body } = {}) {
  return defineTool({
    name: "send_upstairs",
    readOnly: false,
    input,
    needs: over.needs ?? ["desk"],
    ...(over.fixes ? { fixes: over.fixes } : {}),
    run: over.run ?? echo,
  });
}

/** A tool that applies one change and answers with what the store returned. */
function writer(change: Change, needs: Need[] = []) {
  return testTool({
    needs,
    run: async (_got, ctx) => ({ message: "Saved.", saved: await ctx.store.apply(change) }),
  });
}

const decision: Change = {
  kind: "decision",
  decision: { date: "2026-11-11", origin: "founder", source: "test-client", text: "We keep it." },
};

/** A store that loads Lumen, hands every change to `apply` and has no review card to put on the desk. */
function lumenWith(apply: (change: Change) => Promise<string>): CompanyStore {
  const lumen = new MemoryStore(lumenState());
  return { load: () => lumen.load(), apply, reviewParked: async () => null };
}

function memory(over: Partial<CompanyState> = {}): ToolContext {
  return testContext(new MemoryStore({ ...lumenState(), ...over }));
}

async function folder(edit?: (root: string) => Promise<void>): Promise<ToolContext> {
  const root = await lumenFolder();
  await edit?.(root);
  return testContext(new FolderStore(root));
}

const empties: string[] = [];

async function emptyFolder(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "upstairs-empty-"));
  empties.push(root);
  return root;
}

let quiet: MockInstance<typeof console.error>;

beforeEach(() => {
  quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(async () => {
  quiet.mockRestore();
  await removeLumenFolders();
  await Promise.all(empties.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

describe("defineTool", () => {
  it("gives the tool its name, hint, schema and fixes", () => {
    const tool = testTool({ fixes: { title: "Give the card a title." } });
    expect(tool.name).toBe("send_upstairs");
    expect(tool.readOnly).toBe(false);
    expect(tool.input).toBe(input);
    expect(tool.fixes).toEqual({ title: "Give the card a title." });
    expect(testTool().fixes).toEqual({});
  });

  it("gives the tool the files it needs as loaded", async () => {
    const tool = defineTool({
      name: "get_card",
      readOnly: true,
      input: z.object({}),
      needs: ["desk"],
      run: async (_got, _ctx, state) => {
        expectTypeOf(state.company).toEqualTypeOf<Company>();
        expectTypeOf(state.plan).toEqualTypeOf<Plan>();
        expectTypeOf(state.desk).toEqualTypeOf<DeskCard[]>();
        expectTypeOf(state.runs).toEqualTypeOf<Run[] | undefined>();
        return { message: "Done.", cards: state.desk.length };
      },
    });
    expect((await tool.call({}, memory())).body).toEqual({ message: "Done.", cards: 2 });
  });

  it("runs the tool on the checked input and the loaded state", async () => {
    let seen: CompanyState | undefined;
    const tool = testTool({
      run: async (got, _ctx, state) => {
        seen = state;
        return { message: "Done.", got };
      },
    });
    // No parked idea is due, so the review before a write tool adds no card.
    const result = await tool.call({ title: "  Pricing page  ", extra: 1 }, memory({ parked: [] }));
    expect(result).toEqual({
      status: "ok",
      body: { message: "Done.", got: { title: "Pricing page" } },
    });
    expect(seen).toEqual({ ...lumenState(), parked: [] });
  });

  it("gives the tool the issues of the load it runs on", async () => {
    let seen: readonly Issue[] | undefined;
    const tool = defineTool({
      name: "get_agent_brief",
      readOnly: true,
      input: z.object({}),
      needs: [],
      run: async (_got, _ctx, state, issues) => {
        seen = issues;
        return { message: "Done.", agents: state.agents.length };
      },
    });
    const ctx = await folder((root) => writeFile(join(root, "upstairs/agents/juno.md"), "Juno\n"));
    expect((await tool.call({}, ctx)).body).toEqual({ message: "Done.", agents: 0 });
    expect(seen).toEqual([
      { path: "upstairs/agents/juno.md", message: "the file must start with a --- line" },
    ]);
    await tool.call({}, memory());
    expect(seen).toEqual([]);
  });
});

describe("input", () => {
  it("a field sent as null counts as left out", async () => {
    const result = await testTool().call(
      { title: "Pricing page", agent: null, options: [{ label: "Yes", effect: null }] },
      memory(),
    );
    expect(result.status).toBe("ok");
    expect(result.body.got).toEqual({ title: "Pricing page", options: [{ label: "Yes" }] });
    expect(Object.hasOwn(result.body.got as object, "agent")).toBe(false);
  });

  it("names the missing field", async () => {
    const fix = "Correct title and call send_upstairs again.";
    for (const sent of [{}, { title: null }, undefined, null]) {
      const result = await testTool().call(sent, memory());
      expect(result).toEqual({
        status: "invalid_input",
        body: { error: { code: "invalid_input", message: "title is missing", fix } },
      });
    }
  });

  it("names a field with a wrong value and its path", async () => {
    const short = await testTool().call({ title: "ab" }, memory());
    expect(short.body).toEqual({
      error: {
        code: "invalid_input",
        message: "title: Too small: expected string to have >=3 characters",
        fix: "Correct title and call send_upstairs again.",
      },
    });
    const nested = await testTool().call(
      { title: "Pricing", options: [{ label: "Yes" }, {}] },
      memory(),
    );
    expect(nested.body).toEqual({
      error: {
        code: "invalid_input",
        message: "options[1].label is missing",
        fix: "Correct options[1].label and call send_upstairs again.",
      },
    });
  });

  it("names the input when it is not an object", async () => {
    const result = await testTool().call("Pricing page", memory());
    expect(result.body).toEqual({
      error: {
        code: "invalid_input",
        message: "input: Invalid input: expected object, received string",
        fix: "Correct the input and call send_upstairs again.",
      },
    });
  });

  it("uses the tool's fix for a field, by its name or its first part", async () => {
    const tool = testTool({
      fixes: { title: "Give the card a title.", options: "Fix the options." },
    });
    expect((await tool.call({}, memory())).body).toEqual({
      error: { code: "invalid_input", message: "title is missing", fix: "Give the card a title." },
    });
    const nested = await tool.call({ title: "Pricing", options: [{}] }, memory());
    expect(nested.body).toEqual({
      error: {
        code: "invalid_input",
        message: "options[0].label is missing",
        fix: "Fix the options.",
      },
    });
  });

  it("uses the message and fix of a custom check", async () => {
    const tool = defineTool({
      name: "report_result",
      readOnly: false,
      input: z
        .object({ card: z.string().max(8).optional(), run: z.string().max(8).optional() })
        .refine((v) => (v.card === undefined) !== (v.run === undefined), {
          message: "Name exactly one of card and run.",
          params: { fix: "Call report_result with card or with run." },
        }),
      needs: [],
      run: async () => ({ message: "Done." }),
    });
    expect((await tool.call({ card: "P12", run: "A1" }, memory())).body).toEqual({
      error: {
        code: "invalid_input",
        message: "Name exactly one of card and run.",
        fix: "Call report_result with card or with run.",
      },
    });
  });

  it("checks the input before it loads the company", async () => {
    const ctx = testContext(new FolderStore(await emptyFolder()));
    expect((await testTool().call({}, ctx)).status).toBe("invalid_input");
  });
});

describe("setup and broken files", () => {
  it("answers not_set_up without company.md", async () => {
    const ctx = await folder((root) => rm(join(root, "upstairs/company.md")));
    expect(await testTool().call({ title: "Pricing page" }, ctx)).toEqual({
      status: "not_set_up",
      body: { error: NOT_SET_UP },
    });
  });

  it("answers not_set_up without plan.md", async () => {
    const ctx = await folder((root) => rm(join(root, "upstairs/plan.md")));
    expect((await testTool().call({ title: "Pricing page" }, ctx)).body).toEqual({
      error: NOT_SET_UP,
    });
  });

  it("answers not_set_up in a folder without upstairs/ and names no folder", async () => {
    const root = await emptyFolder();
    const result = await testTool({ needs: ["decisions", "desk", "parked", "runs"] }).call(
      { title: "Pricing page" },
      testContext(new FolderStore(root)),
    );
    expect(result).toEqual({ status: "not_set_up", body: { error: NOT_SET_UP } });
    expect(JSON.stringify(result)).not.toContain(root);
  });

  it("answers not_set_up for a store without a company or a plan", async () => {
    expect(
      (await testTool().call({ title: "Pricing page" }, memory({ company: undefined }))).body,
    ).toEqual({ error: NOT_SET_UP });
    expect(
      (await testTool().call({ title: "Pricing page" }, memory({ plan: undefined }))).body,
    ).toEqual({
      error: NOT_SET_UP,
    });
  });

  it("names a broken file", async () => {
    const ctx = await folder(async (root) => {
      const path = join(root, "upstairs/plan.md");
      await writeFile(path, (await readFile(path, "utf8")).replace("2026-11-09", "soon"));
    });
    const result = await testTool().call({ title: "Pricing page" }, ctx);
    expect(result.status).toBe("broken_file");
    const error = (result.body as { error: { code: string; message: string; fix: string } }).error;
    expect(error.code).toBe("broken_file");
    expect(error.message.startsWith("upstairs/plan.md has a problem:")).toBe(true);
    expect(error.message.endsWith(".")).toBe(true);
    expect(error.fix).toBe(brokenFix("upstairs/plan.md"));
  });

  it("names a broken company.md as broken, not as missing", async () => {
    const ctx = await folder((root) => writeFile(join(root, "upstairs/company.md"), "Lumen\n"));
    const result = await testTool().call({ title: "Pricing page" }, ctx);
    expect(result.status).toBe("broken_file");
    expect(JSON.stringify(result.body)).toContain("upstairs/company.md has a problem:");
  });

  it("blocks only the tools that need the broken file", async () => {
    const ctx = await folder((root) =>
      writeFile(join(root, "upstairs/desk.md"), "# Desk\n\n## G01 2026-11-02 decision\n"),
    );
    const blocked = await testTool({ needs: ["desk"] }).call({ title: "Pricing page" }, ctx);
    expect(blocked).toEqual({
      status: "broken_file",
      body: {
        error: {
          code: "broken_file",
          message:
            "upstairs/desk.md has a problem: line 3: entry heading must look like ## G01 · 2026-11-08 · decision.",
          fix: brokenFix("upstairs/desk.md"),
        },
      },
    });
    const free = await testTool({ needs: ["decisions", "parked", "runs"] }).call(
      { title: "Pricing page" },
      ctx,
    );
    expect(free.status).toBe("ok");
  });

  it("names a file that did not load from a store without issues", async () => {
    const result = await testTool({ needs: ["desk"] }).call(
      { title: "Pricing page" },
      memory({ desk: undefined }),
    );
    expect(result.body).toEqual({
      error: {
        code: "broken_file",
        message: "upstairs/desk.md has a problem: the file did not load.",
        fix: brokenFix("upstairs/desk.md"),
      },
    });
  });
});

describe("refusals", () => {
  it("passes on a ToolFailure", async () => {
    const tool = testTool({
      run: async () => {
        throw new ToolFailure("desk_full", "The desk is full.", "Tell the founder.");
      },
    });
    expect(await tool.call({ title: "Pricing page" }, memory())).toEqual({
      status: "desk_full",
      body: {
        error: { code: "desk_full", message: "The desk is full.", fix: "Tell the founder." },
      },
    });
  });

  it("answers busy behind another server's lock", async () => {
    const root = await lumenFolder();
    await writeFile(join(root, "upstairs", LOCK_FILE), '{"pid":1,"id":"other"}\n');
    const ctx = testContext(new FolderStore(root, { lockWaitMs: 100 }));
    expect(await writer(decision).call({ title: "Pricing page" }, ctx)).toEqual({
      status: "busy",
      body: {
        error: {
          code: "busy",
          message: "Another assistant is writing to upstairs/ right now.",
          fix: "Call the tool once more.",
        },
      },
    });
  });

  it("names a file the store refused to write", async () => {
    const ctx = await folder((root) =>
      writeFile(join(root, "upstairs/decisions.md"), "# Decisions\n\n## D1 2026-11-02 founder\n"),
    );
    expect(await writer(decision).call({ title: "Pricing page" }, ctx)).toEqual({
      status: "broken_file",
      body: {
        error: {
          code: "broken_file",
          message:
            "upstairs/decisions.md has a problem: line 3: entry heading must look like ## D1 · 2026-11-08 · founder.",
          fix: brokenFix("upstairs/decisions.md"),
        },
      },
    });
  });

  it("answers not_found for a card that is not on the desk", async () => {
    const tool = writer({ kind: "card_block", code: "G99", block: "Done." });
    expect(await tool.call({ title: "Pricing page" }, memory())).toEqual({
      status: "not_found",
      body: {
        error: {
          code: "not_found",
          message: "There is no card G99 on this desk.",
          fix: "Check the card code with the founder. Do not guess another code.",
        },
      },
    });
  });

  it("answers not_found for a run that is not in the run log", async () => {
    const tool = writer({ kind: "run_block", id: "A9", status: "done", block: "Done." });
    expect(await tool.call({ title: "Pricing page" }, memory())).toEqual({
      status: "not_found",
      body: {
        error: {
          code: "not_found",
          message: "There is no run A9 in the run log.",
          fix: "Check the run id with the founder. Do not guess another id.",
        },
      },
    });
  });
});

describe("changes", () => {
  it("writes the change of a write tool", async () => {
    const store = new MemoryStore(lumenState());
    const result = await writer(decision).call({ title: "Pricing page" }, testContext(store));
    expect(result).toEqual({ status: "ok", body: { message: "Saved.", saved: "D3" } });
    expect(store.snapshot().decisions?.map((d) => d.id)).toEqual(["D1", "D2", "D3"]);
  });

  it("never lets a read tool write", async () => {
    const store = new MemoryStore(lumenState());
    const tool = defineTool({
      name: "get_company_context",
      readOnly: true,
      input: z.object({}),
      needs: [],
      run: async (_got, ctx) => ({ message: "Done.", saved: await ctx.store.apply(decision) }),
    });
    expect(await tool.call({}, testContext(store))).toEqual({
      status: "error",
      body: { error: ERROR },
    });
    expect(store.snapshot()).toEqual(lumenState());
  });

  it("lets a write tool make one change per call", async () => {
    const store = new MemoryStore(lumenState());
    const tool = testTool({
      needs: [],
      run: async (_got, ctx) => {
        await ctx.store.apply(decision);
        return { message: "Saved.", saved: await ctx.store.apply(decision) };
      },
    });
    const result = await tool.call({ title: "Pricing page" }, testContext(store));
    expect(result).toEqual({ status: "error", body: { error: ERROR } });
    expect(store.snapshot().decisions?.map((d) => d.id)).toEqual(["D1", "D2", "D3"]);
  });
});

describe("unexpected errors", () => {
  it("hides an unexpected error", async () => {
    const tool = testTool({
      run: async () => {
        throw new Error("secret at /home/founder/upstairs/plan.md");
      },
    });
    const result = await tool.call({ title: "Pricing page" }, memory());
    expect(result).toEqual({ status: "error", body: { error: ERROR } });
    const text = JSON.stringify(result);
    expect(text).not.toContain("stack");
    expect(text).not.toContain("secret");
    expect(quiet).toHaveBeenCalledOnce();
  });

  it("hides a value the store would not take", async () => {
    const tool = writer({ kind: "fact", topic: "../x", line: "- x", date: "2026-11-11" });
    const result = await tool.call({ title: "Pricing page" }, memory());
    expect(result).toEqual({ status: "error", body: { error: ERROR } });
    expect(JSON.stringify(result)).not.toMatch(/\.\.\/x|slug/);
    // The store's own message went to stderr only.
    expect(String(quiet.mock.calls[0]?.[1])).toContain("memory topic ../x is not a slug");
  });

  it("names no folder when upstairs/ is gone before a write", async () => {
    const root = await emptyFolder();
    const gone = new FolderStore(root);
    const tool = writer(decision);
    const result = await tool.call(
      { title: "Pricing page" },
      testContext(lumenWith((change) => gone.apply(change))),
    );
    expect(result).toEqual({ status: "error", body: { error: ERROR } });
    expect(JSON.stringify(result)).not.toContain(root);
    // The raw error named the absolute path; it went to stderr only.
    expect(String(quiet.mock.calls[0]?.[1])).toMatch(/ENOENT/);
    expect(String(quiet.mock.calls[0]?.[1])).toContain(root);
  });

  it("hides a store that fails to load", async () => {
    const store: CompanyStore = {
      load: async () => {
        throw new Error("EACCES: permission denied, open '/home/founder/upstairs/plan.md'");
      },
      apply: async () => "D3",
      reviewParked: async () => null,
    };
    const result = await testTool().call({ title: "Pricing page" }, testContext(store));
    expect(result).toEqual({ status: "error", body: { error: ERROR } });
  });

  it("hides a thrown value that is not an Error", async () => {
    const tool = testTool({
      run: async () => {
        throw "plain text";
      },
    });
    expect((await tool.call({ title: "Pricing page" }, memory())).body).toEqual({ error: ERROR });
  });
});

describe("refresh", () => {
  const reader = defineTool({
    name: "get_card",
    readOnly: true,
    input: z.object({}),
    needs: [],
    run: async (_got, _ctx, state) => ({ message: "Done.", week: state.plan.week_start }),
  });

  it("runs before a read tool loads, and adds nothing when the state is current", async () => {
    const order: string[] = [];
    const store = new MemoryStore(lumenState());
    const ctx = testContext(
      {
        load: () => {
          order.push("load");
          return store.load();
        },
        apply: (change) => store.apply(change),
        reviewParked: async () => null,
      },
      {
        refresh: async () => {
          order.push("refresh");
          return undefined;
        },
      },
    );
    const { body } = await reader.call({}, ctx);
    expect(order).toEqual(["refresh", "load"]);
    expect(Object.keys(body)).toEqual(["message", "week"]);
  });

  it("says when an old state was current, as data beside the tool's own answer", async () => {
    const last_synced = "2026-11-11T09:30:00.000Z";
    const ctx = testContext(memory().store, { refresh: async () => ({ last_synced }) });
    const { status, body } = await reader.call({}, ctx);
    expect(status).toBe("ok");
    expect(body).toMatchObject({ message: "Done.", desk_sync: { current: false, last_synced } });
  });

  it("never runs for a write tool or an input that is refused, and never fails a call", async () => {
    const refresh = vi.fn(async () => {
      throw new Error("offline");
    });
    const onError = vi.fn();
    const ctx = testContext(memory().store, { refresh, onError });
    await testTool().call({ title: "Pricing page" }, ctx);
    await reader.call("no object", ctx);
    expect(refresh).not.toHaveBeenCalled();
    const { status, body } = await reader.call({}, ctx);
    expect(status).toBe("ok");
    expect(body.desk_sync).toEqual({ current: false, last_synced: null });
    expect(onError).toHaveBeenCalledTimes(1);
  });
});

describe("onCall", () => {
  it("reports each call once without content", async () => {
    const entries: unknown[] = [];
    const ctx = memory();
    const counted = testContext(ctx.store, { onCall: (entry) => entries.push(entry) });
    await testTool().call({ title: "Secret pricing page" }, counted);
    await testTool().call({ title: "zq" }, counted);
    await testTool({
      run: async () => {
        throw new Error("Secret failure");
      },
    }).call({ title: "Secret pricing page" }, counted);
    expect(entries).toHaveLength(3);
    expect(entries.map((e) => Object.keys(e as object).sort())).toEqual([
      ["ms", "status", "tool"],
      ["ms", "status", "tool"],
      ["ms", "status", "tool"],
    ]);
    expect(entries).toMatchObject([
      { tool: "send_upstairs", status: "ok" },
      { tool: "send_upstairs", status: "invalid_input" },
      { tool: "send_upstairs", status: "error" },
    ]);
    for (const entry of entries as { ms: unknown }[]) {
      expect(Number.isInteger(entry.ms)).toBe(true);
      expect(entry.ms as number).toBeGreaterThanOrEqual(0);
    }
    expect(JSON.stringify(entries)).not.toMatch(/Secret|zq/);
  });

  it("keeps the result when onCall throws", async () => {
    const ctx = testContext(new MemoryStore(lumenState()), {
      onCall: () => {
        throw new Error("the log is full");
      },
    });
    expect((await testTool().call({ title: "Pricing page" }, ctx)).status).toBe("ok");
  });
});

describe("onError", () => {
  // The remote server keeps only the tool and the error's name (decision 220): a context with
  // onError gets every error the frame would write to stderr, and stderr gets nothing.
  function logged(over: Partial<ToolContext> = {}, store?: CompanyStore) {
    const entries: { tool: string; error: unknown }[] = [];
    const ctx = testContext(store ?? new MemoryStore(lumenState()), {
      onError: (entry) => entries.push(entry),
      ...over,
    });
    return { ctx, entries };
  }

  it("gets an unexpected error with its tool, and stderr gets nothing", async () => {
    const { ctx, entries } = logged();
    const thrown = new Error("Secret pricing page");
    const result = await testTool({
      run: async () => {
        throw thrown;
      },
    }).call({ title: "Secret pricing page" }, ctx);
    expect(result).toEqual({ status: "error", body: { error: ERROR } });
    expect(entries).toEqual([{ tool: "send_upstairs", error: thrown }]);
    expect(quiet).not.toHaveBeenCalled();
  });

  it("gets a failed review of the parked ideas and a failed report of the call", async () => {
    const lumen = new MemoryStore(lumenState());
    const review = new Error("review failed");
    const report = new Error("the log is full");
    const { ctx, entries } = logged(
      {
        onCall: () => {
          throw report;
        },
      },
      {
        load: () => lumen.load(),
        apply: (change) => lumen.apply(change),
        reviewParked: async () => {
          throw review;
        },
      },
    );
    expect((await testTool().call({ title: "Pricing page" }, ctx)).status).toBe("ok");
    expect(entries).toEqual([
      { tool: "send_upstairs", error: review },
      { tool: "send_upstairs", error: report },
    ]);
    expect(quiet).not.toHaveBeenCalled();
  });

  it("keeps the result when onError throws", async () => {
    const { ctx } = logged({
      onError: () => {
        throw new Error("the log is gone");
      },
    });
    const result = await testTool({
      run: async () => {
        throw new Error("x");
      },
    }).call({ title: "Pricing page" }, ctx);
    expect(result).toEqual({ status: "error", body: { error: ERROR } });
    expect(quiet).not.toHaveBeenCalled();
  });

  it("gets no expected refusal", async () => {
    const { ctx, entries } = logged();
    await testTool().call({ title: "zq" }, ctx);
    expect(entries).toEqual([]);
  });
});

describe("fill", () => {
  it("puts each value into its mark", () => {
    expect(fill("<path> has a problem: <first issue>.", { path: "a.md", "first issue": "b" })).toBe(
      "a.md has a problem: b.",
    );
  });

  it("puts values in once, so a value that holds a mark stays as it is", () => {
    expect(fill("Correct <path> and call <tool> again.", { path: "<tool>", tool: "capture" })).toBe(
      "Correct <tool> and call capture again.",
    );
  });

  it("leaves a mark without a value, and never reads an inherited key", () => {
    expect(fill("<constructor> <code>", {})).toBe("<constructor> <code>");
  });
});
