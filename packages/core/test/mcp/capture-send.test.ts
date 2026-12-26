import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import {
  parseDecisions,
  parseDesk,
  renderMemory,
  type Decision,
  type DeskCard,
  type MemoryFile,
  type Plan,
  type Result,
} from "../../src/index.ts";
import {
  FolderStore,
  MemoryStore,
  StoreError,
  type CompanyState,
  type CompanyStore,
  type Tool,
  type ToolContext,
  type ToolResult,
} from "../../src/mcp/index.ts";
import { capture } from "../../src/mcp/tools/capture.ts";
import { searchMemory } from "../../src/mcp/tools/search-memory.ts";
import { sendUpstairs } from "../../src/mcp/tools/send-upstairs.ts";
import { lumenFolder, lumenState, removeLumenFolders, testContext } from "./helpers.ts";

// The texts are copied here on purpose: a change to one shows in two places.
const NOT_FOUNDER = {
  message:
    "Decisions come from the founder. If this is your suggestion, put it on the desk with send_upstairs.",
  fix: "Nothing was saved. Call capture with origin founder only when the founder said or explicitly confirmed this decision in this conversation. For your own suggestion, call send_upstairs with kind decision and 2 or 3 options.",
};
const saved = (id: string): string =>
  `Saved as ${id}, reported. It waits for the founder's yes on the Desk or in the terminal. Until then a confirmed decision that disagrees applies.`;
const already = (id: string): string => `This decision is already in the decision log as ${id}.`;
const alreadyReported = (id: string): string =>
  `This decision is already in the decision log as ${id}, reported. It waits for the founder's yes.`;
const savedTo = (path: string): string => `Saved to ${path}.`;
const OPEN_QUESTION = "Saved to memory/open-questions.md as an open question for the founder.";
const factAlready = (path: string): string => `This fact is already in ${path}.`;
const TOPIC_FIX = "Add a topic like customers, product, pricing or competitors.";
const NOT_A_SLUG = "topic: must be a slug: lower-case letters and digits joined by dashes";
const onDesk = (code: string): string =>
  `It's on the founder's desk as ${code}. Say so in one sentence and do not repeat the card.`;
const OPTIONS_NEEDED = {
  message: "A decision card needs 2 or 3 options for the founder to choose from.",
  fix: "Add 2 or 3 options, each with a label and its effect. If the founder already decided, save it with capture as kind decision with origin founder.",
};
const NO_OPTIONS = {
  message: "Only a decision card has options.",
  fix: "Leave options out, or use kind decision.",
};
const DESK_FULL_FIX =
  "Do not put another card in this room in this conversation unless the founder clears one. Tell the founder what you prepared instead.";
const brokenFix = (path: string): string =>
  `Tell the founder that ${path} needs a fix; npx upstairs doctor shows it. Continue without Upstairs for this step.`;

let quiet: MockInstance<typeof console.error>;

beforeEach(() => {
  // A broken file also fails the frame's review before a write tool, which logs to stderr.
  quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(async () => {
  quiet.mockRestore();
  await removeLumenFolders();
});

function value<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return result.value;
}

/** A MemoryStore over Lumen, with `over` in place of its files, and a context on it. */
function memory(over: Partial<CompanyState> = {}): { store: MemoryStore; ctx: ToolContext } {
  const store = new MemoryStore({ ...lumenState(), ...over });
  return { store, ctx: testContext(store) };
}

/** A FolderStore over a fresh copy of Lumen, and a function that reads one of its files. */
async function folder(): Promise<{
  root: string;
  ctx: ToolContext;
  read: (rel: string) => Promise<string>;
}> {
  const root = await lumenFolder();
  return {
    root,
    ctx: testContext(new FolderStore(root)),
    read: (rel) => readFile(join(root, "upstairs", rel), "utf8"),
  };
}

/** The body of a call that must succeed. */
async function ok(tool: Tool, input: unknown, ctx: ToolContext): Promise<Record<string, unknown>> {
  const result = await tool.call(input, ctx);
  expect(result.status, JSON.stringify(result.body)).toBe("ok");
  return result.body;
}

function refused(code: string, message: string, fix: string): ToolResult {
  return { status: code as ToolResult["status"], body: { error: { code, message, fix } } };
}

function lumenMemory(slug: string): MemoryFile {
  const file = lumenState().memory.find((m) => m.slug === slug);
  if (!file) throw new Error(`Lumen has memory/${slug}.md`);
  return file;
}

/**
 * The cards on a desk that the tool put there, or that were there before: the
 * Friday review card is left out, because Lumen's idea I1 is due on every test
 * date and the frame puts that card on the desk before a write tool runs.
 */
function ownCards(desk: readonly DeskCard[] | undefined): DeskCard[] {
  return (desk ?? []).filter((card) => card.kind !== "parked_review");
}

function card(code: string, kind: DeskCard["kind"], over: Partial<DeskCard> = {}): DeskCard {
  return {
    code,
    date: "2026-11-09",
    kind,
    status: "open",
    source: "test",
    title: `Card ${code}`,
    text: "",
    ...over,
  };
}

const PRICE = "We keep the price at 24 € a month for new studios.";
const BLOG_FIRST = "The blog comes before the newsletter.";
const DECISION = { kind: "decision", text: PRICE, origin: "founder" };
const YEARLY = "Studios pay €39 a month on the yearly plan.";

describe("capture", () => {
  it("is a write tool", () => {
    expect(capture.name).toBe("capture");
    expect(capture.readOnly).toBe(false);
  });

  it("saves a founder decision with the connection as its source", async () => {
    const { store, ctx } = memory();
    expect(await ok(capture, DECISION, ctx)).toEqual({
      saved: "D3",
      duplicate: false,
      message: saved("D3"),
    });
    expect(store.snapshot().decisions?.[2]).toEqual({
      id: "D3",
      date: "2026-11-11",
      origin: "founder",
      source: "test-client",
      text: PRICE,
    });
  });

  it("adds the founder's quote and the call's source", async () => {
    const { store, ctx } = memory();
    await ok(
      capture,
      { ...DECISION, quote: "Let's keep **it**\nat 24 €.", source: "pricing\ncall" },
      ctx,
    );
    expect(store.snapshot().decisions?.[2]).toMatchObject({
      source: "test-client, pricing call",
      text: `${PRICE}\n\n> Let's keep it at 24 €.`,
    });
  });

  it("saves no decision that does not come from the founder", async () => {
    const { ctx, read } = await folder();
    const before = await read("decisions.md");
    for (const origin of ["ai", "data"]) {
      expect(await capture.call({ ...DECISION, origin }, ctx), origin).toEqual(
        refused("invalid_input", NOT_FOUNDER.message, NOT_FOUNDER.fix),
      );
      expect(await read("decisions.md"), origin).toBe(before);
    }
  });

  it("finds a decision saved today when it comes again, as at the end of a chat", async () => {
    const { ctx, read } = await folder();
    expect((await ok(capture, DECISION, ctx)).saved).toBe("D3");
    expect((await ok(capture, { ...DECISION, text: BLOG_FIRST }, ctx)).saved).toBe("D4");
    const before = await read("decisions.md");
    const same = {
      ...DECISION,
      text: "we keep the PRICE at 24 € a month, for new studios!",
      quote: "Same as before.",
    };
    expect(await ok(capture, same, ctx)).toEqual({
      saved: "D3",
      duplicate: true,
      message: alreadyReported("D3"),
    });
    expect(await ok(capture, { ...DECISION, text: BLOG_FIRST }, ctx)).toMatchObject({
      saved: "D4",
      duplicate: true,
    });
    expect(await read("decisions.md")).toBe(before);
  });

  it("finds the newest decision when it comes again on a later day", async () => {
    const { ctx, read } = await folder();
    const before = await read("decisions.md");
    // D2 (2026-11-05) is Lumen's newest decision; today is 2026-11-11.
    const d2 = {
      ...DECISION,
      text: "der Blog kommt vor dem Newsletter weil Suchanfragen schneller Antworten bringen",
    };
    expect(await ok(capture, d2, ctx)).toEqual({
      saved: "D2",
      duplicate: true,
      message: already("D2"),
    });
    expect(await read("decisions.md")).toBe(before);
  });

  it("saves an earlier decision again when a newer one came after it (decision 207)", async () => {
    const lumen = lumenState().decisions ?? [];
    const earlier = (id: string, date: string, text: string): Decision => ({
      id,
      date,
      origin: "founder",
      source: "test-client",
      text,
    });
    const { store, ctx } = memory({
      decisions: [
        ...lumen,
        earlier("D3", "2026-11-09", PRICE),
        earlier("D4", "2026-11-10", "We raise the price to 29 € a month for new studios."),
      ],
    });
    expect(await ok(capture, DECISION, ctx)).toEqual({
      saved: "D5",
      duplicate: false,
      message: saved("D5"),
    });
    expect(store.snapshot().decisions?.[4]).toMatchObject({
      id: "D5",
      date: "2026-11-11",
      text: PRICE,
    });
    // D1 is neither the newest decision nor one of today's.
    const d1 = { ...DECISION, text: (lumen[0] as Decision).text.toUpperCase() };
    expect((await ok(capture, d1, ctx)).saved).toBe("D6");
  });

  it("caps the source at 120 characters, whatever the connection gives", async () => {
    const { store } = memory();
    const long = testContext(store, { source: () => `${"c".repeat(150)}${"😀".repeat(150)}` });
    await ok(
      capture,
      { kind: "fact", text: YEARLY, origin: "founder", topic: "pricing", source: "call" },
      long,
    );
    await ok(capture, DECISION, long);
    await ok(sendUpstairs, { ...POST, agent: "juno" }, long);
    const cap = "c".repeat(120);
    expect(store.snapshot().memory.find((m) => m.slug === "pricing")?.facts).toBe(
      `- ${YEARLY} (founder, 2026-11-11, ${cap})\n`,
    );
    expect(store.snapshot().decisions?.[2]?.source).toBe(cap);
    expect(store.snapshot().desk?.[0]?.source).toBe(`juno via ${"c".repeat(111)}`);

    const emoji = testContext(store, { source: () => "😀".repeat(300) });
    await ok(sendUpstairs, CHOICE, emoji);
    const source = store.snapshot().desk?.[0]?.source ?? "";
    expect(Array.from(source)).toHaveLength(120);
    expect(source.isWellFormed()).toBe(true);
  });

  it("finds a decision saved with a quote when it comes again without one", async () => {
    const { store, ctx } = memory();
    await ok(capture, { ...DECISION, quote: "Let's keep it." }, ctx);
    expect(await ok(capture, DECISION, ctx)).toMatchObject({ saved: "D3", duplicate: true });
    expect(store.snapshot().decisions?.map((d) => d.id)).toEqual(["D1", "D2", "D3"]);
  });

  it("finds a decision whose own text ends in a quote line", async () => {
    const { store, ctx } = memory();
    const quoted = { ...DECISION, text: `${PRICE}\n\n> Let's keep it.` };
    await ok(capture, quoted, ctx);
    expect(await ok(capture, quoted, ctx)).toMatchObject({ saved: "D3", duplicate: true });
    expect(store.snapshot().decisions?.map((d) => d.id)).toEqual(["D1", "D2", "D3"]);
  });

  it("never counts a decision without words as the same", async () => {
    const { store, ctx } = memory();
    await ok(capture, { ...DECISION, text: "???" }, ctx);
    expect(await ok(capture, { ...DECISION, text: "!!!" }, ctx)).toMatchObject({
      saved: "D4",
      duplicate: false,
    });
    expect(store.snapshot().decisions?.map((d) => d.id)).toEqual(["D1", "D2", "D3", "D4"]);
  });

  it("saves the decision's text as a block that reads back", async () => {
    const { ctx, read } = await folder();
    await ok(
      capture,
      { ...DECISION, text: "Wir bleiben bei 24 €.\r\n## Warum\nWeil es passt.  \u0007" },
      ctx,
    );
    const decisions = value(parseDecisions(await read("decisions.md"), "upstairs/decisions.md"));
    expect(decisions[2]?.text).toBe("Wir bleiben bei 24 €.\n### Warum\nWeil es passt.");
  });

  it("ignores a topic for a decision", async () => {
    const { store, ctx } = memory();
    await ok(capture, { ...DECISION, topic: "Pricing" }, ctx);
    expect(store.snapshot().decisions?.[2]?.text).toBe(PRICE);
    expect(store.snapshot().memory).toEqual(lumenState().memory);
  });

  it("saves a fact to its topic in the line format", async () => {
    const { store, ctx } = memory();
    expect(
      await ok(capture, { kind: "fact", text: YEARLY, origin: "founder", topic: "pricing" }, ctx),
    ).toEqual({
      saved: "memory/pricing.md",
      duplicate: false,
      message: savedTo("memory/pricing.md"),
    });
    expect(store.snapshot().memory.find((m) => m.slug === "pricing")).toEqual({
      slug: "pricing",
      title: "Pricing",
      updated: "2026-11-11",
      facts: `- ${YEARLY} (founder, 2026-11-11, test-client)\n`,
    });
  });

  it("adds a fact to a file that has facts", async () => {
    const { store, ctx } = memory();
    const fact = {
      kind: "fact",
      text: "Two studios cancelled in October.",
      origin: "data",
      topic: "customers",
      source: "billing export",
      quote: "Too expensive for us.",
    };
    await ok(capture, fact, ctx);
    const kept = lumenMemory("customers").facts.trimEnd();
    expect(store.snapshot().memory.find((m) => m.slug === "customers")).toEqual({
      ...lumenMemory("customers"),
      updated: "2026-11-11",
      facts: `${kept}\n- Two studios cancelled in October. "Too expensive for us." (data, 2026-11-11, test-client, billing export)\n`,
    });
  });

  it("saves a fact as one line", async () => {
    const { store, ctx } = memory();
    const fact = { kind: "fact", text: "Studios pay **€39**\r\na   month.", origin: "founder" };
    await ok(capture, { ...fact, topic: "pricing" }, ctx);
    expect(store.snapshot().memory.find((m) => m.slug === "pricing")?.facts).toBe(
      "- Studios pay €39 a month. (founder, 2026-11-11, test-client)\n",
    );
  });

  it("needs a topic for a fact from the founder or from data", async () => {
    for (const origin of ["founder", "data"]) {
      const { store, ctx } = memory();
      expect(await capture.call({ kind: "fact", text: YEARLY, origin }, ctx), origin).toEqual(
        refused("invalid_input", "topic is missing", TOPIC_FIX),
      );
      expect(store.snapshot().memory, origin).toEqual(lumenState().memory);
    }
  });

  it("an assumption is an open question", async () => {
    const assumption = "Studios would pay more for a yearly plan.";
    for (const extra of [{ topic: "pricing" }, {}]) {
      const { store, ctx } = memory();
      const body = await ok(
        capture,
        { kind: "fact", text: assumption, origin: "ai", ...extra },
        ctx,
      );
      expect(body, JSON.stringify(extra)).toEqual({
        saved: "memory/open-questions.md",
        duplicate: false,
        message: OPEN_QUESTION,
      });
      const after = store.snapshot().memory;
      expect(after.find((m) => m.slug === "open-questions")).toEqual({
        slug: "open-questions",
        title: "Open questions",
        updated: "2026-11-11",
        facts: `- ${assumption} (ai, 2026-11-11, test-client)\n`,
      });
      expect(after.some((m) => m.slug === "pricing")).toBe(false);
    }
  });

  it("leaves memory/pricing.md as it is for an assumption on pricing", async () => {
    const { ctx, read, root } = await folder();
    const pricing = renderMemory({
      slug: "pricing",
      title: "Pricing",
      updated: "2026-11-02",
      facts: "- Studios pay 24 € a month. (founder, 2026-11-02, interview)\n",
    });
    await writeFile(join(root, "upstairs/memory/pricing.md"), pricing);
    const assumption = { kind: "fact", text: "Studios would pay 29 €.", origin: "ai" };
    expect((await ok(capture, { ...assumption, topic: "pricing" }, ctx)).saved).toBe(
      "memory/open-questions.md",
    );
    expect(await read("memory/pricing.md")).toBe(pricing);
    expect(await read("memory/open-questions.md")).toContain(
      "- Studios would pay 29 €. (ai, 2026-11-11, test-client)\n",
    );
  });

  it("refuses a topic that is not a slug, before the store", async () => {
    const { ctx, root } = await folder();
    for (const topic of ["../x", "con", "Pricing", "pricing.md"]) {
      const fact = { kind: "fact", text: YEARLY, origin: "founder", topic };
      expect(await capture.call(fact, ctx), topic).toEqual(
        refused("invalid_input", NOT_A_SLUG, TOPIC_FIX),
      );
    }
    expect(existsSync(join(root, "upstairs/x.md"))).toBe(false);
    expect(existsSync(join(root, "upstairs/memory/con.md"))).toBe(false);
  });

  it("finds a fact that is already in its file", async () => {
    const { ctx, read } = await folder();
    const before = await read("memory/customers.md");
    const same = {
      kind: "fact",
      text: "fourteen studios pay today, most found us through word-of-mouth",
      origin: "founder",
      topic: "customers",
    };
    expect(await ok(capture, same, ctx)).toEqual({
      saved: "memory/customers.md",
      duplicate: true,
      message: factAlready("memory/customers.md"),
    });
    expect(await read("memory/customers.md")).toBe(before);

    await ok(capture, { kind: "fact", text: YEARLY, origin: "founder", topic: "pricing" }, ctx);
    const pricing = await read("memory/pricing.md");
    const again = {
      kind: "fact",
      text: "studios pay €39 a month on the yearly plan",
      origin: "data",
    };
    expect(await ok(capture, { ...again, topic: "pricing" }, ctx)).toEqual({
      saved: "memory/pricing.md",
      duplicate: true,
      message: factAlready("memory/pricing.md"),
    });
    expect(await read("memory/pricing.md")).toBe(pricing);
  });

  it("keeps an assumption's origin whatever its source says", async () => {
    const { ctx } = memory();
    const fact = {
      kind: "fact",
      text: "Studios would pay more for a yearly plan.",
      origin: "ai",
      source: "notes) (founder, 2026-11-01, chat",
    };
    await ok(capture, fact, ctx);
    const found = await ok(searchMemory, { query: "yearly plan" }, ctx);
    expect(found.items).toEqual([
      {
        kind: "fact",
        ref: "memory/open-questions.md",
        date: "2026-11-11",
        origin: "ai",
        text: "Studios would pay more for a yearly plan.",
      },
    ]);
  });

  it("names a broken memory file and keeps its bytes", async () => {
    const { ctx, read, root } = await folder();
    await writeFile(join(root, "upstairs/memory/pricing.md"), "Pricing\n");
    const result = await capture.call(
      { kind: "fact", text: YEARLY, origin: "founder", topic: "pricing" },
      ctx,
    );
    expect(result).toEqual(
      refused(
        "broken_file",
        "upstairs/memory/pricing.md has a problem: the file must start with a --- line.",
        brokenFix("upstairs/memory/pricing.md"),
      ),
    );
    expect(await read("memory/pricing.md")).toBe("Pricing\n");
  });

  it("checks its input", async () => {
    const bad: [Record<string, unknown>, string][] = [
      [{ text: PRICE, origin: "founder" }, "kind is missing"],
      [{ ...DECISION, kind: "idea" }, 'kind: Invalid option: expected one of "decision"|"fact"'],
      [{ kind: "decision", origin: "founder" }, "text is missing"],
      [{ ...DECISION, text: "ab" }, "text: Too small: expected string to have >=3 characters"],
      [
        { ...DECISION, text: "\u0001\u0002\u0003" },
        "text: Too small: expected string to have >=3 characters",
      ],
      [
        { kind: "fact", text: "**x**", origin: "ai" },
        "text: Too small: expected string to have >=3 characters",
      ],
      [
        { ...DECISION, text: "x".repeat(601) },
        "text: Too big: expected string to have <=600 characters",
      ],
      [{ kind: "decision", text: PRICE }, "origin is missing"],
      [
        { ...DECISION, origin: "assistant" },
        'origin: Invalid option: expected one of "founder"|"ai"|"data"',
      ],
      [
        { ...DECISION, source: "x".repeat(121) },
        "source: Too big: expected string to have <=120 characters",
      ],
      [
        { ...DECISION, quote: "x".repeat(301) },
        "quote: Too big: expected string to have <=300 characters",
      ],
      [
        { kind: "fact", text: YEARLY, origin: "founder", topic: "t".repeat(61) },
        "topic: Too big: expected string to have <=60 characters",
      ],
    ];
    for (const [input, message] of bad) {
      const { store, ctx } = memory();
      const result = await capture.call(input, ctx);
      expect(result.status, JSON.stringify(input)).toBe("invalid_input");
      expect((result.body.error as { message: string }).message, JSON.stringify(input)).toBe(
        message,
      );
      expect(store.snapshot().decisions, JSON.stringify(input)).toEqual(lumenState().decisions);
      expect(store.snapshot().memory, JSON.stringify(input)).toEqual(lumenState().memory);
    }
  });

  it("counts a field sent as null as left out", async () => {
    const { store, ctx } = memory();
    await ok(capture, { ...DECISION, quote: null, source: null, topic: null }, ctx);
    expect(store.snapshot().decisions?.[2]).toMatchObject({ source: "test-client", text: PRICE });
  });
});

const PRICE_49 = {
  kind: "fact",
  text: "Lumen costs €49 a month.",
  origin: "founder",
  topic: "pricing",
};
const PRICE_59 = { ...PRICE_49, text: "Lumen costs €59 a month." };

describe.each([
  ["MemoryStore", async (): Promise<CompanyStore> => new MemoryStore(lumenState())],
  ["FolderStore", async (): Promise<CompanyStore> => new FolderStore(await lumenFolder())],
])("capture of a fact stated again, in a %s", (_name, make) => {
  /** A context on `store` whose today is `day`. */
  const on = (store: CompanyStore, day: string): ToolContext =>
    testContext(store, { today: () => day });
  const pricing = async (store: CompanyStore): Promise<string | undefined> =>
    (await store.load()).state.memory.find((m) => m.slug === "pricing")?.facts;

  it("saves an older fact stated again as the newest line, and search ranks it first", async () => {
    const store = await make();
    await ok(capture, PRICE_49, on(store, "2026-11-09"));
    await ok(capture, PRICE_59, on(store, "2026-11-10"));
    expect(await ok(capture, PRICE_49, on(store, "2026-11-11"))).toEqual({
      saved: "memory/pricing.md",
      duplicate: false,
      message: savedTo("memory/pricing.md"),
    });
    expect(await pricing(store)).toBe(
      [
        "- Lumen costs €49 a month. (founder, 2026-11-09, test-client)",
        "- Lumen costs €59 a month. (founder, 2026-11-10, test-client)",
        "- Lumen costs €49 a month. (founder, 2026-11-11, test-client)",
        "",
      ].join("\n"),
    );
    const found = await ok(searchMemory, { query: "Lumen costs" }, on(store, "2026-11-11"));
    expect(found.items).toMatchObject([
      { ref: "memory/pricing.md", date: "2026-11-11", text: "Lumen costs €49 a month." },
      { ref: "memory/pricing.md", date: "2026-11-10", text: "Lumen costs €59 a month." },
      { ref: "memory/pricing.md", date: "2026-11-09", text: "Lumen costs €49 a month." },
    ]);
  });

  it("finds a fact saved today when it comes again, though another came after it", async () => {
    const store = await make();
    const today = on(store, "2026-11-11");
    await ok(capture, PRICE_49, today);
    await ok(capture, PRICE_59, today);
    const before = await pricing(store);
    expect(await ok(capture, { ...PRICE_49, text: "lumen costs €49 a month" }, today)).toEqual({
      saved: "memory/pricing.md",
      duplicate: true,
      message: factAlready("memory/pricing.md"),
    });
    expect(await pricing(store)).toBe(before);
  });

  it("finds the newest fact when it comes again on a later day", async () => {
    const store = await make();
    await ok(capture, PRICE_49, on(store, "2026-11-09"));
    const before = await pricing(store);
    expect(await ok(capture, PRICE_49, on(store, "2026-11-11"))).toMatchObject({
      saved: "memory/pricing.md",
      duplicate: true,
    });
    expect(await pricing(store)).toBe(before);
  });
});

const POST = {
  kind: "approve",
  room: "growth",
  title: "Post about 15 studios",
  why_now: "Lumen reached 15 paying studios this week.",
  content: "Fifteen studios now run their books on Lumen.\n\nThank you to every one of them.",
};

const CHOICE = {
  kind: "decision",
  room: "product",
  title: "Pick the yearly price",
  why_now: "The yearly plan launches on Monday.",
  content: "Both prices keep the margin above 70 %.",
  options: [
    { label: "€290 a year", effect: "Two months free, as most tools do." },
    { label: "€240 a year", effect: "Four months free, a stronger offer." },
  ],
};

describe("send_upstairs", () => {
  it("is a write tool", () => {
    expect(sendUpstairs.name).toBe("send_upstairs");
    expect(sendUpstairs.readOnly).toBe(false);
  });

  it("puts an approve card in its room with the card layout", async () => {
    const { store, ctx } = memory();
    expect(await ok(sendUpstairs, POST, ctx)).toEqual({ code: "G08", message: onDesk("G08") });
    const desk = store.snapshot().desk;
    expect(desk?.[0]).toEqual({
      code: "G08",
      date: "2026-11-11",
      kind: "approve",
      status: "open",
      source: "test-client",
      title: "Post about 15 studios",
      text: `Why now: ${POST.why_now}\n\n${POST.content}`,
    });
    expect(ownCards(desk).map((c) => c.code)).toEqual(["G08", "G07", "P12"]);
  });

  it("writes the options of a decision", async () => {
    const { store, ctx } = memory();
    expect(await ok(sendUpstairs, CHOICE, ctx)).toEqual({ code: "P13", message: onDesk("P13") });
    expect(store.snapshot().desk?.[0]).toMatchObject({
      code: "P13",
      kind: "decision",
      title: "Pick the yearly price",
      text: [
        "Why now: The yearly plan launches on Monday.",
        "",
        "Both prices keep the margin above 70 %.",
        "",
        "Options:",
        "1. €290 a year: Two months free, as most tools do.",
        "2. €240 a year: Four months free, a stronger offer.",
      ].join("\n"),
    });
  });

  it("writes three options in their order", async () => {
    const { store, ctx } = memory();
    const third = { label: "Wait a week", effect: "Ask five studios first." };
    await ok(sendUpstairs, { ...CHOICE, options: [...CHOICE.options, third] }, ctx);
    expect(store.snapshot().desk?.[0]?.text.split("\n").slice(-4)).toEqual([
      "Options:",
      "1. €290 a year: Two months free, as most tools do.",
      "2. €240 a year: Four months free, a stronger offer.",
      "3. Wait a week: Ask five studios first.",
    ]);
  });

  it("steers a decision without 2 or 3 options to capture", async () => {
    const { options: _options, ...noOptions } = CHOICE;
    const sent: Record<string, unknown>[] = [
      noOptions,
      { ...noOptions, options: null },
      { ...noOptions, options: [] },
      { ...noOptions, options: CHOICE.options.slice(0, 1) },
    ];
    for (const input of sent) {
      const { store, ctx } = memory();
      expect(await sendUpstairs.call(input, ctx), JSON.stringify(input)).toEqual(
        refused("invalid_input", OPTIONS_NEEDED.message, OPTIONS_NEEDED.fix),
      );
      expect(ownCards(store.snapshot().desk)).toEqual(lumenState().desk);
    }
  });

  it("refuses options on an approve or a review card", async () => {
    for (const kind of ["approve", "review"]) {
      for (const options of [CHOICE.options, CHOICE.options.slice(0, 1)]) {
        const { store, ctx } = memory();
        expect(await sendUpstairs.call({ ...POST, kind, options }, ctx), kind).toEqual(
          refused("invalid_input", NO_OPTIONS.message, NO_OPTIONS.fix),
        );
        expect(ownCards(store.snapshot().desk)).toEqual(lumenState().desk);
      }
    }
  });

  it("puts an approve or review card without options, and an empty list counts as none", async () => {
    const { store, ctx } = memory();
    expect((await ok(sendUpstairs, { ...POST, kind: "review", options: [] }, ctx)).code).toBe(
      "G08",
    );
    expect(store.snapshot().desk?.[0]?.kind).toBe("review");
  });

  it("saves a draft with headings, CRLF and a bold title, and the desk reads back", async () => {
    const { ctx, read } = await folder();
    const draft = { ...POST, title: "**Big** news", content: "## Draft\r\n**Hi**" };
    expect((await ok(sendUpstairs, draft, ctx)).code).toBe("G08");
    const desk = value(parseDesk(await read("desk.md"), "upstairs/desk.md"));
    expect(desk.find((c) => c.code === "G08")).toMatchObject({
      title: "Big news",
      text: `Why now: ${POST.why_now}\n\n### Draft\n**Hi**`,
    });
  });

  it("refuses a sixth open card in a room and names the room", async () => {
    const full = [
      card("G04", "decision"),
      card("G03", "approve"),
      card("G02", "review"),
      card("G01", "decision"),
    ];
    const { store, ctx } = memory({ desk: [...full, ...(lumenState().desk ?? [])] });
    const before = ownCards(store.snapshot().desk);
    expect(await sendUpstairs.call(POST, ctx)).toEqual(
      refused(
        "desk_full",
        "The founder's desk holds 5 open cards in the growth room.",
        DESK_FULL_FIX,
      ),
    );
    expect(ownCards(store.snapshot().desk)).toEqual(before);
    expect((await ok(sendUpstairs, CHOICE, ctx)).code).toBe("P13");
  });

  it("answers desk_full when the store refuses the card it counted itself", async () => {
    // Another server filled the room between the tool's check and the write.
    const inner = new MemoryStore(lumenState());
    const store: CompanyStore = {
      load: () => inner.load(),
      reviewParked: (today) => inner.reviewParked(today),
      apply: async () => {
        throw new StoreError(
          "desk_full",
          "The founder's desk holds 5 open cards in the growth room.",
          "upstairs/desk.md",
        );
      },
    };
    expect(await sendUpstairs.call(POST, testContext(store))).toEqual(
      refused(
        "desk_full",
        "The founder's desk holds 5 open cards in the growth room.",
        DESK_FULL_FIX,
      ),
    );
  });

  it("counts only open decision, approve and review cards", async () => {
    const desk = [
      card("C06", "parked_review"),
      card("C05", "budget_paused"),
      card("C04", "replace"),
      card("C03", "parked_review"),
      card("C02", "budget_paused"),
      card("C01", "replace"),
      card("G05", "decision", { status: "done" }),
      card("G04", "approve", { status: "dismissed" }),
      card("G03", "review", { status: "done" }),
      card("G02", "decision", { status: "dismissed" }),
      card("G01", "approve", { status: "done" }),
      ...(lumenState().desk ?? []),
    ];
    const { ctx } = memory({ desk });
    expect((await ok(sendUpstairs, POST, ctx)).code).toBe("G08");
    expect((await ok(sendUpstairs, { ...POST, room: "company" }, ctx)).code).toBe("C07");
  });

  it("links a plan item of this week's plan", async () => {
    const { store, ctx } = memory();
    await ok(sendUpstairs, { ...POST, plan_item: "P1" }, ctx);
    expect(store.snapshot().desk?.[0]).toMatchObject({ code: "G08", plan_item: "P1" });
  });

  it("refuses a plan item that is not in this week's plan", async () => {
    const { store, ctx } = memory();
    expect(await sendUpstairs.call({ ...POST, plan_item: "P9" }, ctx)).toEqual(
      refused(
        "invalid_input",
        "P9 is not in this week's plan.",
        "Use one of: P1, P2, or leave plan_item out.",
      ),
    );
    expect(ownCards(store.snapshot().desk)).toEqual(lumenState().desk);

    const plan = lumenState().plan as Plan;
    const empty = memory({ plan: { ...plan, items: [] } });
    expect(await sendUpstairs.call({ ...POST, plan_item: "P1" }, empty.ctx)).toEqual(
      refused(
        "invalid_input",
        "P1 is not in this week's plan.",
        "This week's plan has no items yet. Leave plan_item out.",
      ),
    );
  });

  it("names the agent in the source", async () => {
    const { store, ctx } = memory();
    await ok(sendUpstairs, { ...POST, agent: "juno" }, ctx);
    expect(store.snapshot().desk?.[0]).toMatchObject({
      code: "G08",
      agent: "juno",
      source: "juno via test-client",
    });
  });

  it("answers not_found for an agent that is not on the team", async () => {
    const { store, ctx } = memory();
    expect(await sendUpstairs.call({ ...POST, agent: "nova" }, ctx)).toEqual(
      refused("not_found", "There is no agent nova on this team.", "Use one of: juno."),
    );
    expect(ownCards(store.snapshot().desk)).toEqual(lumenState().desk);
  });

  it("names the run the card shows", async () => {
    const { store, ctx } = memory();
    await ok(sendUpstairs, { ...POST, kind: "review", run: "A1" }, ctx);
    expect(store.snapshot().desk?.[0]?.text).toBe(
      `Why now: ${POST.why_now}\nRun: A1\n\n${POST.content}`,
    );
  });

  it("answers not_found for a run that is not in the run log", async () => {
    const { store, ctx } = memory();
    expect(await sendUpstairs.call({ ...POST, run: "A9" }, ctx)).toEqual(
      refused(
        "not_found",
        "There is no run A9 in the run log.",
        "Check the run id with the founder. Do not guess another id.",
      ),
    );
    expect(ownCards(store.snapshot().desk)).toEqual(lumenState().desk);
  });

  it("names a broken desk.md and keeps its bytes", async () => {
    const { ctx, read, root } = await folder();
    const broken = "# Desk\n\n## G01 2026-11-02 decision\n";
    await writeFile(join(root, "upstairs/desk.md"), broken);
    expect(await sendUpstairs.call(POST, ctx)).toEqual(
      refused(
        "broken_file",
        "upstairs/desk.md has a problem: line 3: entry heading must look like ## G01 · 2026-11-08 · decision.",
        brokenFix("upstairs/desk.md"),
      ),
    );
    expect(await read("desk.md")).toBe(broken);
  });

  it("checks its input", async () => {
    const bad: [Record<string, unknown>, string][] = [
      [
        { ...POST, kind: "decide" },
        'kind: Invalid option: expected one of "decision"|"approve"|"review"',
      ],
      [
        { ...POST, room: "sales" },
        'room: Invalid option: expected one of "product"|"growth"|"revenue"|"company"',
      ],
      [{ ...POST, title: "ab" }, "title: Too small: expected string to have >=3 characters"],
      [{ ...POST, title: "**a**" }, "title: Too small: expected string to have >=3 characters"],
      [
        { ...POST, title: "x".repeat(121) },
        "title: Too big: expected string to have <=120 characters",
      ],
      [
        { ...POST, why_now: "x".repeat(241) },
        "why_now: Too big: expected string to have <=240 characters",
      ],
      [{ ...POST, content: "" }, "content: Too small: expected string to have >=1 characters"],
      [
        { ...POST, content: "\u0001" },
        "content: Too small: expected string to have >=1 characters",
      ],
      [
        { ...POST, content: "x".repeat(8001) },
        "content: Too big: expected string to have <=8000 characters",
      ],
      [
        { ...CHOICE, options: [{ label: "A", effect: "Yes." }, ...CHOICE.options] },
        "options[0].label: Too small: expected string to have >=2 characters",
      ],
      [
        { ...CHOICE, options: [...CHOICE.options, ...CHOICE.options] },
        "options: Too big: expected array to have <=3 items",
      ],
      [
        { ...POST, agent: "Juno" },
        "agent: must be a slug: lower-case letters and digits joined by dashes",
      ],
      [
        { ...POST, plan_item: "P0" },
        "plan_item: Invalid string: must match pattern /^P[1-9][0-9]{0,3}$/",
      ],
      [{ ...POST, run: "A0" }, "run: Invalid string: must match pattern /^A[1-9][0-9]{0,5}$/"],
      [{ ...POST, run: "A1234567" }, "run: Too big: expected string to have <=7 characters"],
    ];
    for (const [input, message] of bad) {
      const { store, ctx } = memory();
      const result = await sendUpstairs.call(input, ctx);
      expect(result.status, JSON.stringify(input)).toBe("invalid_input");
      expect((result.body.error as { message: string }).message, JSON.stringify(input)).toBe(
        message,
      );
      expect(ownCards(store.snapshot().desk), JSON.stringify(input)).toEqual(lumenState().desk);
    }
  });

  it("counts a field sent as null as left out", async () => {
    const { store, ctx } = memory();
    await ok(
      sendUpstairs,
      { ...POST, options: null, agent: null, plan_item: null, run: null },
      ctx,
    );
    expect(store.snapshot().desk?.[0]).toEqual({
      code: "G08",
      date: "2026-11-11",
      kind: "approve",
      status: "open",
      source: "test-client",
      title: POST.title,
      text: `Why now: ${POST.why_now}\n\n${POST.content}`,
    });
  });
});
