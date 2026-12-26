import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Decision, DeskCard, MemoryFile, ParkedIdea, Run } from "../../src/index.ts";
import {
  FolderStore,
  MemoryStore,
  type CompanyState,
  type Tool,
  type ToolContext,
  type ToolResult,
} from "../../src/mcp/index.ts";
import { HOW_TO_WORK, TOOL_TEXTS } from "../../src/mcp/texts.ts";
import { getAgentBrief } from "../../src/mcp/tools/get-agent-brief.ts";
import { getCard } from "../../src/mcp/tools/get-card.ts";
import { getCompanyContext } from "../../src/mcp/tools/get-company-context.ts";
import { searchMemory } from "../../src/mcp/tools/search-memory.ts";
import { LANDING_ANSWERS, LANDING_CARD, landingDecision } from "./landing-card.ts";
import { lumenFolder, lumenState, removeLumenFolders, testContext } from "./helpers.ts";

// The texts are copied here on purpose: a change to one shows in two places.
const CONTEXT_OK = "Upstairs is connected. Follow how_to_work.";
const OLD_PLAN =
  "This plan is for the week of 2026-11-09. Tell the founder before you start new work.";
const NOTHING = "The company memory has nothing on this. Ask the founder instead of guessing.";
const found = (n: number): string => `Found ${n} items. Stay consistent with the confirmed ones.`;
const NO_CARD_FIX = "Check the card code with the founder. Do not guess another code.";
const NO_AGENTS_FIX =
  "The team has no agents yet. Work as the founder's assistant without an agent.";
const brokenFix = (path: string): string =>
  `Tell the founder that ${path} needs a fix; npx upstairs doctor shows it. Continue without Upstairs for this step.`;

// Lumen as the tools give it back. D2 started with the assistant and the
// founder confirmed it: the origin stays as the file holds it.
const D1 = {
  id: "D1",
  date: "2026-11-02",
  origin: "founder",
  status: "reported",
  text: "Wir starten mit Gründern in Deutschland und halten den Preis bei 24 € im Monat.",
};
const D2 = {
  id: "D2",
  date: "2026-11-05",
  origin: "ai",
  status: "confirmed",
  confirmed: "founder",
  text: "Der Blog kommt vor dem Newsletter, weil Suchanfragen schneller Antworten bringen.",
};
const P1 = { id: "P1", text: "Publish three onboarding articles" };
const JUNO_GOAL = "3 articles live this week targeting onboarding keywords";
const CUSTOMERS_LINE = "Fourteen studios pay today. Most found us through word of mouth.";
const I1 = {
  kind: "parked",
  ref: "I1",
  date: "2026-11-04",
  text: "Ein Rechner für den Stundensatz als Lead-Magnet.",
};

function memory(over: Partial<CompanyState> = {}, ctx: Partial<ToolContext> = {}): ToolContext {
  return testContext(new MemoryStore({ ...lumenState(), ...over }), ctx);
}

/** The body of a call that must succeed. */
async function ok(tool: Tool, input: unknown, ctx = memory()): Promise<Record<string, unknown>> {
  const result = await tool.call(input, ctx);
  expect(result.status, JSON.stringify(result.body)).toBe("ok");
  return result.body;
}

function refused(code: string, message: string, fix: string): ToolResult {
  return { status: code as ToolResult["status"], body: { error: { code, message, fix } } };
}

function decision(n: number, date: string, text = `Decision number ${n}.`): Decision {
  return { id: `D${n}`, date, origin: "founder", source: "test-client", text };
}

function card(code: string, date: string, status: DeskCard["status"] = "open"): DeskCard {
  return {
    code,
    date,
    kind: "approve",
    status,
    source: "test-client",
    title: `Card ${code}`,
    text: "",
  };
}

function customersWith(facts: string): MemoryFile[] {
  return [{ slug: "customers", title: "Customers", updated: "2026-11-10", facts }];
}

afterEach(async () => {
  await removeLumenFolders();
});

describe("the read tools", () => {
  const tools = [getCompanyContext, searchMemory, getAgentBrief, getCard];
  const valid: Record<string, unknown> = {
    get_company_context: {},
    search_memory: { query: "customers" },
    get_agent_brief: { agent: "juno" },
    get_card: { card: "G07" },
  };
  const needs: Record<string, string[]> = {
    get_company_context: ["decisions", "desk", "parked"],
    search_memory: ["decisions", "parked"],
    get_agent_brief: ["runs"],
    get_card: ["desk", "decisions"],
  };

  it("are the four read tools, in order, and read only", () => {
    expect(tools.map((t) => t.name)).toEqual([
      "get_company_context",
      "search_memory",
      "get_agent_brief",
      "get_card",
    ]);
    for (const tool of tools) expect(tool.readOnly, tool.name).toBe(true);
  });

  it("are blocked only by a broken file they need", async () => {
    for (const tool of tools) {
      for (const file of ["decisions", "parked", "desk", "runs"] as const) {
        const result = await tool.call(valid[tool.name], memory({ [file]: undefined }));
        const blocked = needs[tool.name]?.includes(file) ?? false;
        expect(result.status, `${tool.name} without ${file}`).toBe(blocked ? "broken_file" : "ok");
      }
    }
  });

  it("change nothing", async () => {
    const store = new MemoryStore(lumenState());
    for (const tool of tools) {
      expect((await tool.call(valid[tool.name], testContext(store))).status).toBe("ok");
    }
    expect(store.snapshot()).toEqual(lumenState());
  });

  it("mark a decision the founder confirmed, and keep its origin", async () => {
    const lists = {
      get_company_context: (await ok(getCompanyContext, {})).decisions,
      get_card: (await ok(getCard, { card: "G07" })).decisions,
      search_memory: (await ok(searchMemory, { query: "decision" })).items,
    };
    for (const [tool, list] of Object.entries(lists)) {
      const byId = new Map(
        (list as { id?: string; ref?: string }[]).map((d) => [d.id ?? d.ref, d]),
      );
      expect(byId.get("D2"), tool).toMatchObject({ origin: "ai", confirmed: "founder" });
      expect(byId.get("D1"), tool).toMatchObject({ origin: "founder" });
      expect(Object.hasOwn(byId.get("D1") as object, "confirmed"), tool).toBe(false);
    }
  });
});

describe("a decision chosen on a card", () => {
  const [ship = ""] = LANDING_ANSWERS;
  const over = { desk: [LANDING_CARD], decisions: [landingDecision(ship)] };
  const given = {
    date: "2026-11-10",
    origin: "founder",
    status: "confirmed",
    question: LANDING_CARD.title,
    text: ship,
  };

  it("has its question beside its text in every read tool", async () => {
    const D = { id: "D1", ...given };
    expect((await ok(getCompanyContext, {}, memory(over))).decisions).toEqual([D]);
    expect((await ok(getCard, { card: "P03" }, memory(over))).decisions).toEqual([D]);
    expect((await ok(searchMemory, { query: "Thursday" }, memory(over))).items).toEqual([
      { kind: "decision", ref: "D1", ...given },
    ]);
  });

  it("has no question once the card is open again, and is still found by its own words", async () => {
    const open = { ...over, desk: [{ ...LANDING_CARD, status: "open" as const }] };
    const { question: _, ...rest } = given;
    expect((await ok(getCompanyContext, {}, memory(open))).decisions).toEqual([
      { id: "D1", ...rest },
    ]);
    expect((await ok(searchMemory, { query: "Thursday" }, memory(open))).items).toEqual([
      { kind: "decision", ref: "D1", ...rest },
    ]);
  });

  it("never pushes out a decision whose own words match as well (the review's case)", async () => {
    const cards = Array.from({ length: 8 }, (_, i) => ({ ...LANDING_CARD, code: `P1${i}` }));
    const asked = cards.map((c, i) =>
      landingDecision("Fix old files first: Claude Code handles empty rows. It ships next week.", {
        id: `D${i + 2}`,
        date: "2026-11-11",
        source: `upstairs desk ${c.code}`,
      }),
    );
    const own = landingDecision("The payments import stays free.", { source: "upstairs desk D9" });
    const found = await ok(
      searchMemory,
      { query: "payments import" },
      memory({ desk: cards, decisions: [own, ...asked] }),
    );
    const refs = (found.items as { ref: string }[]).map((item) => item.ref);
    expect(refs).toHaveLength(8);
    expect(refs).toContain("D1");
  });

  it("is still found when desk.md does not read", async () => {
    const root = await lumenFolder(over);
    await writeFile(join(root, "upstairs/desk.md"), "# Desk\n\nbroken\n");
    const { question: _, ...rest } = given;
    const ctx = testContext(new FolderStore(root));
    expect((await ok(searchMemory, { query: "Thursday" }, ctx)).items).toEqual([
      { kind: "decision", ref: "D1", ...rest },
    ]);
  });

  it("is read without a change to decisions.md or desk.md", async () => {
    const root = await lumenFolder(over);
    const files = ["decisions.md", "desk.md"].map((name) => join(root, "upstairs", name));
    const bytes = () => Promise.all(files.map((path) => readFile(path)));
    const before = await bytes();
    const ctx = testContext(new FolderStore(root));
    await ok(getCompanyContext, {}, ctx);
    await ok(getCard, { card: "P03" }, ctx);
    await ok(searchMemory, { query: "payments" }, ctx);
    expect(await bytes()).toEqual(before);
  });
});

describe("get_company_context", () => {
  it("gives Lumen's company, plan, team, decisions, desk and memory", async () => {
    expect(await ok(getCompanyContext, {})).toStrictEqual({
      company: {
        name: "Lumen",
        offer: "Bookkeeping for small studios in Zürich, from €49 a month",
        audience: "Design studios with 2 to 10 people",
        stage: 3,
        floor: "Studio",
        numbers: { mrr_eur: 1200, customers: 14 },
        voice: "Plain, warm, short sentences",
        about: "Lumen sells to studios that dislike spreadsheets.",
      },
      plan: {
        week_start: "2026-11-09",
        current: true,
        quarter_goal: "25 paying customers by the end of the year",
        small_minutes: 30,
        open: [{ ...P1, agent: "juno" }],
        done: [{ id: "P2", text: "Call five trial users" }],
        notes: "Keep the week small.",
      },
      team: [{ slug: "juno", name: "Juno", role: "growth-seo", room: "growth", goal: JUNO_GOAL }],
      decisions: [D2, D1],
      desk: [
        { code: "G07", kind: "review", title: "Blog draft is ready" },
        { code: "P12", kind: "decision", title: "Pick the first integration" },
      ],
      parked_open: 1,
      memory: [{ topic: "customers", title: "Customers", updated: "2026-11-08" }],
      how_to_work: HOW_TO_WORK,
      message: CONTEXT_OK,
    });
  });

  it("says when the plan is for an earlier week", async () => {
    const body = await ok(getCompanyContext, {}, memory({}, { thisWeek: () => "2026-11-16" }));
    expect(body.plan).toMatchObject({ week_start: "2026-11-09", current: false });
    expect(body.message).toBe(`${CONTEXT_OK} ${OLD_PLAN}`);
  });

  it("counts a plan for a later week as current", async () => {
    const body = await ok(getCompanyContext, {}, memory({}, { thisWeek: () => "2026-11-02" }));
    expect(body.plan).toMatchObject({ current: true });
    expect(body.message).toBe(CONTEXT_OK);
  });

  it("leaves out what a plan or an item does not have", async () => {
    const plan = { week_start: "2026-11-09", small_minutes: 20, items: [], notes: "" };
    const body = await ok(getCompanyContext, {}, memory({ plan }));
    expect(body.plan).toStrictEqual({
      week_start: "2026-11-09",
      current: true,
      small_minutes: 20,
      open: [],
      done: [],
      notes: "",
    });
  });

  it("gives the 10 latest decisions of the log, the latest first", async () => {
    const decisions = Array.from({ length: 12 }, (_, i) =>
      decision(i + 1, `2026-11-${String(i + 1).padStart(2, "0")}`),
    );
    // "Newer" means later in the log, whatever the date says (decision 370).
    decisions.push(decision(13, "2026-11-01"));
    const body = await ok(getCompanyContext, {}, memory({ decisions }));
    const ids = (body.decisions as { id: string }[]).map((d) => d.id);
    expect(ids).toEqual(["D13", "D12", "D11", "D10", "D9", "D8", "D7", "D6", "D5", "D4"]);
  });

  it("puts the later of two decisions of one day first", async () => {
    const decisions = [decision(1, "2026-11-05"), decision(2, "2026-11-05")];
    const body = await ok(getCompanyContext, {}, memory({ decisions }));
    expect((body.decisions as { id: string }[]).map((d) => d.id)).toEqual(["D2", "D1"]);
  });

  it("gives the 10 newest open cards, newest first", async () => {
    const desk = [
      card("G01", "2026-11-01", "done"),
      ...Array.from({ length: 11 }, (_, i) =>
        card(`P${String(i + 1).padStart(2, "0")}`, `2026-11-${String(i + 1).padStart(2, "0")}`),
      ),
      card("C01", "2026-11-20", "dismissed"),
    ];
    const body = await ok(getCompanyContext, {}, memory({ desk }));
    const codes = (body.desk as { code: string }[]).map((c) => c.code);
    expect(codes).toEqual(["P11", "P10", "P09", "P08", "P07", "P06", "P05", "P04", "P03", "P02"]);
  });

  it("counts only open parked ideas", async () => {
    const lumen = lumenState().parked ?? [];
    const idea = (id: string, status: ParkedIdea["status"]): ParkedIdea => ({
      ...(lumen[0] as ParkedIdea),
      id,
      status,
    });
    const parked = [...lumen, idea("I2", "open"), idea("I3", "done"), idea("I4", "dropped")];
    expect((await ok(getCompanyContext, {}, memory({ parked }))).parked_open).toBe(2);
  });

  it("works on a company without decisions, desk, parked ideas, agents or memory", async () => {
    const body = await ok(
      getCompanyContext,
      {},
      memory({ decisions: [], desk: [], parked: [], agents: [], memory: [] }),
    );
    expect(body).toMatchObject({ team: [], decisions: [], desk: [], parked_open: 0, memory: [] });
  });

  it("reads the same from the folder as from memory", async () => {
    const ctx = testContext(new FolderStore(await lumenFolder()));
    expect(await ok(getCompanyContext, {}, ctx)).toStrictEqual(await ok(getCompanyContext, {}));
  });

  it("leaves a broken memory file out", async () => {
    const root = await lumenFolder();
    await writeFile(join(root, "upstairs/memory/pricing.md"), "Pricing: Lumen costs €49.\n");
    const ctx = testContext(new FolderStore(root));
    const result = await getCompanyContext.call({}, ctx);
    expect(result.status).toBe("ok");
    expect(result.body.memory).toEqual([
      { topic: "customers", title: "Customers", updated: "2026-11-08" },
    ]);
    // And out of the search.
    expect(await ok(searchMemory, { query: "pricing" }, ctx)).toEqual({
      items: [],
      message: NOTHING,
    });
  });
});

describe("search_memory", () => {
  it("finds a fact by its topic", async () => {
    expect(await ok(searchMemory, { query: "customers" })).toStrictEqual({
      items: [
        { kind: "fact", ref: "memory/customers.md", origin: "unknown", text: CUSTOMERS_LINE },
      ],
      message: found(1),
    });
  });

  it("finds a parked idea", async () => {
    expect((await ok(searchMemory, { query: "Lead-Magnet" })).items).toStrictEqual([I1]);
  });

  it("finds decisions by their kind", async () => {
    const body = await ok(searchMemory, { query: "decision" });
    const asItem = ({ id, ...rest }: { id: string }) => ({ kind: "decision", ref: id, ...rest });
    expect(body.items).toStrictEqual([asItem(D2), asItem(D1)]);
    expect(body.message).toBe(found(2));
  });

  it("says when it finds nothing", async () => {
    expect(await ok(searchMemory, { query: "zebra" })).toStrictEqual({
      items: [],
      message: NOTHING,
    });
  });

  it("gives at most limit items, 8 when it is left out", async () => {
    const one = await ok(searchMemory, { query: "customers decision", limit: 1 });
    expect((one.items as { ref: string }[]).map((i) => i.ref)).toEqual(["D2"]);
    expect(one.message).toBe(found(1));

    const lines = Array.from({ length: 12 }, (_, i) => `- Studio ${i + 1} pays monthly.`);
    const ctx = memory({ memory: customersWith(`${lines.join("\n")}\n`) });
    expect((await ok(searchMemory, { query: "customers" }, ctx)).items).toHaveLength(8);
    expect((await ok(searchMemory, { query: "customers", limit: 20 }, ctx)).items).toHaveLength(12);
  });

  it("returns the origin of every decision and fact", async () => {
    const lumen = lumenState().memory[0] as MemoryFile;
    const ctx = memory({
      memory: [{ ...lumen, facts: `${lumen.facts}- x (ai, 2026-11-10, test-client)\n` }],
    });
    expect((await ok(searchMemory, { query: "customers" }, ctx)).items).toStrictEqual([
      { kind: "fact", ref: "memory/customers.md", date: "2026-11-10", origin: "ai", text: "x" },
      { kind: "fact", ref: "memory/customers.md", origin: "unknown", text: CUSTOMERS_LINE },
    ]);
    const decisions = (await ok(searchMemory, { query: "decision" }, ctx)).items as {
      ref: string;
      origin: string;
    }[];
    expect(decisions.map((d) => [d.ref, d.origin])).toEqual([
      ["D2", "ai"],
      ["D1", "founder"],
    ]);
    const [parked] = (await ok(searchMemory, { query: "Lead-Magnet" }, ctx)).items as object[];
    expect(parked).toBeDefined();
    expect(Object.hasOwn(parked as object, "origin")).toBe(false);
  });

  it("reads the Upstairs suffix of a fact line and nothing else", async () => {
    const facts = [
      "# Customers",
      "",
      "- Studios pay yearly. (founder, 2026-11-11, juno via test-client, call (notes))",
      "- Twelve studios renewed. (data, 2026-11-09, billing export)",
      "- The guard counts customers weekly. (rule, 2026-11-08, upstairs focus guard)",
      "- Customers (the studios) pay by card.",
      "- Customers churn in spring. (ai, 2026-13-01, test-client)",
      "  Customers like short calls.  ",
    ].join("\n");
    const ctx = memory({ memory: customersWith(`${facts}\n`) });
    expect((await ok(searchMemory, { query: "customers" }, ctx)).items).toStrictEqual([
      {
        kind: "fact",
        ref: "memory/customers.md",
        date: "2026-11-11",
        origin: "founder",
        text: "Studios pay yearly.",
      },
      {
        kind: "fact",
        ref: "memory/customers.md",
        date: "2026-11-09",
        origin: "data",
        text: "Twelve studios renewed.",
      },
      {
        kind: "fact",
        ref: "memory/customers.md",
        date: "2026-11-08",
        origin: "rule",
        text: "The guard counts customers weekly.",
      },
      // Every line scores 2 on the topic. The lines without a date come last,
      // the later line of the file first.
      {
        kind: "fact",
        ref: "memory/customers.md",
        origin: "unknown",
        text: "Customers like short calls.",
      },
      {
        kind: "fact",
        ref: "memory/customers.md",
        origin: "unknown",
        text: "Customers churn in spring. (ai, 2026-13-01, test-client)",
      },
      {
        kind: "fact",
        ref: "memory/customers.md",
        origin: "unknown",
        text: "Customers (the studios) pay by card.",
      },
    ]);
  });

  it("ranks by score, then newest, then the later entry", async () => {
    const pricing: MemoryFile = {
      slug: "pricing",
      title: "Pricing",
      updated: "2026-11-10",
      facts: [
        "- Yearly plans wait until spring. (founder, 2026-11-01, interview)",
        "- Lumen costs €49 a month. (founder, 2026-11-03, interview)",
        "Studios pay by card.",
        "- Lumen has no setup fee. (founder, 2026-11-03, interview)",
      ].join("\n"),
    };
    const decisions = [
      decision(9, "2026-11-03", "Pricing stays at €49."),
      decision(10, "2026-11-03", "Pricing gets a yearly plan."),
    ];
    const ctx = memory({ memory: [pricing], decisions, parked: [] });
    const items = (await ok(searchMemory, { query: "pricing yearly", limit: 20 }, ctx)).items as {
      ref: string;
      text: string;
    }[];
    // Facts score 2 on the topic, plus 1 for "yearly" in the text. Decisions
    // have no topic: 1 for each query word in the text.
    expect(items.map((i) => [i.ref, i.text])).toEqual([
      ["memory/pricing.md", "Yearly plans wait until spring."], // 3
      ["memory/pricing.md", "Lumen has no setup fee."], // 2, 2026-11-03, later line
      ["memory/pricing.md", "Lumen costs €49 a month."], // 2, 2026-11-03
      ["D10", "Pricing gets a yearly plan."], // 2, 2026-11-03, ref D10
      ["memory/pricing.md", "Studios pay by card."], // 2, no date
      ["D9", "Pricing stays at €49."], // 1
    ]);
  });

  it("puts the later of two decisions of one day first", async () => {
    const decisions = [
      decision(9, "2026-11-03", "Pricing stays at €49."),
      decision(10, "2026-11-03", "Pricing stays at €49 for studios."),
    ];
    const items = (await ok(searchMemory, { query: "pricing" }, memory({ decisions }))).items as {
      ref: string;
    }[];
    expect(items.map((i) => i.ref)).toEqual(["D10", "D9"]);
  });

  it("leaves out parked ideas that are done or dropped", async () => {
    const lumen = (lumenState().parked ?? [])[0] as ParkedIdea;
    const ctx = memory({
      parked: [
        { ...lumen, status: "dropped" },
        { ...lumen, id: "I2", status: "done" },
        { ...lumen, id: "I3" },
      ],
    });
    const items = (await ok(searchMemory, { query: "Lead-Magnet" }, ctx)).items as {
      ref: string;
    }[];
    expect(items.map((i) => i.ref)).toEqual(["I3"]);
  });

  it("refuses a query or a limit out of range", async () => {
    for (const input of [
      {},
      { query: " a " },
      { query: "x".repeat(121) },
      { query: "customers", limit: 0 },
      { query: "customers", limit: 21 },
      { query: "customers", limit: 2.5 },
    ]) {
      const result = await searchMemory.call(input, memory());
      expect(result.status, JSON.stringify(input)).toBe("invalid_input");
    }
  });
});

describe("get_agent_brief", () => {
  const JUNO = {
    agent: {
      slug: "juno",
      name: "Juno",
      role: "growth-seo",
      room: "growth",
      job: "Write briefs and drafts. Never publish without the founder.",
      goal: JUNO_GOAL,
      metric: { source: "search_console", key: "clicks_7d" },
      budget_eur_month: 10,
      schedule: "weekdays 09:00",
      skills: ["seo-brief", "article-writing", "writing-rules"],
      connections: ["search_console"],
    },
    plan_items: [{ ...P1, done: false }],
    runs_this_week: 1,
    message: "Loaded the brief of Juno.",
  };

  it("finds the agent by its slug or its name, in any case", async () => {
    for (const agent of ["juno", "Juno", "  JUNO  "]) {
      expect(await ok(getAgentBrief, { agent }), agent).toStrictEqual(JUNO);
    }
  });

  it("prefers a slug to another agent's name, and reads a name as one line", async () => {
    const [juno] = lumenState().agents;
    if (!juno) throw new Error("Lumen has no agent");
    const agents = [
      { ...juno, slug: "aria", name: "Juno" },
      juno,
      { ...juno, slug: "sam", name: "Sam  Lee" },
    ];
    const ctx = memory({ agents });
    const slugOf = async (agent: string): Promise<unknown> =>
      ((await ok(getAgentBrief, { agent }, ctx)).agent as { slug: string }).slug;
    expect(await slugOf("Juno")).toBe("juno");
    expect(await slugOf("sam lee")).toBe("sam");
    expect(await slugOf("SAM\n LEE")).toBe("sam");
  });

  it("matches a name in composed and decomposed form", async () => {
    const [juno] = lumenState().agents;
    if (!juno) throw new Error("Lumen has no agent");
    const composed = "Jürgen";
    const decomposed = "Jürgen";
    for (const [stored, sent] of [
      [composed, decomposed],
      [decomposed, composed],
      [decomposed, decomposed.toUpperCase()],
    ] as const) {
      const ctx = memory({ agents: [{ ...juno, slug: "growth-seo", name: stored }] });
      const body = await ok(getAgentBrief, { agent: sent }, ctx);
      expect((body.agent as { slug: string }).slug, `${stored} by ${sent}`).toBe("growth-seo");
    }
  });

  it("counts this week's runs of the agent only", async () => {
    const a1 = (lumenState().runs ?? [])[0] as Run;
    const runs: Run[] = [
      a1,
      { ...a1, id: "A2", date: "2026-11-08" },
      { ...a1, id: "A3", date: "2026-11-16" },
      { ...a1, id: "A4", agent: "nova" },
      { ...a1, id: "A5", date: "2026-11-15", status: "blocked" },
    ];
    expect((await ok(getAgentBrief, { agent: "juno" }, memory({ runs }))).runs_this_week).toBe(2);
    const next = memory({ runs }, { thisWeek: () => "2026-11-16" });
    expect((await ok(getAgentBrief, { agent: "juno" }, next)).runs_this_week).toBe(1);
  });

  it("leaves out a schedule the agent does not have", async () => {
    const [juno] = lumenState().agents;
    if (!juno) throw new Error("Lumen has no agent");
    const { schedule: _schedule, ...rest } = juno;
    const body = await ok(getAgentBrief, { agent: "juno" }, memory({ agents: [rest] }));
    expect(Object.hasOwn(body.agent as object, "schedule")).toBe(false);
  });

  it("names the agents there are when it finds none", async () => {
    expect(await getAgentBrief.call({ agent: "nova" }, memory())).toEqual(
      refused("not_found", "There is no agent nova on this team.", "Use one of: juno."),
    );
  });

  it("says so when the team has no agents", async () => {
    expect(await getAgentBrief.call({ agent: "juno" }, memory({ agents: [] }))).toEqual(
      refused("not_found", "There is no agent juno on this team.", NO_AGENTS_FIX),
    );
  });

  it("refuses an empty or a long agent", async () => {
    for (const agent of ["", "   ", "x".repeat(61)]) {
      expect((await getAgentBrief.call({ agent }, memory())).status, agent).toBe("invalid_input");
    }
  });

  // rc Task 11 (decision 743 item 6): the brief's sections, from the host.
  const BRIEF = {
    hash: "a".repeat(64),
    cut: ["Relevant facts"],
    sections: [
      { title: "Task", text: "- Write the article." },
      { title: "Fixed rules", text: "These rules come first." },
      { title: "Company", text: "- Name: Lumen" },
    ],
  };

  it("adds the brief the host builds, for the agent it found, by its slug", async () => {
    const calls: Array<{ agent: string; today: string; agents: string[] }> = [];
    const ctx = memory(
      {},
      {
        brief: async ({ state, agent, today }) => {
          calls.push({ agent, today, agents: state.agents.map((a) => a.slug) });
          return BRIEF;
        },
      },
    );
    const body = await ok(getAgentBrief, { agent: "Juno" }, ctx);
    expect(body).toStrictEqual({ ...JUNO, brief: BRIEF });
    expect(calls).toEqual([{ agent: "juno", today: "2026-11-11", agents: ["juno"] }]);
    expect((body.brief as typeof BRIEF).sections.map((s) => s.title)).toEqual([
      "Task",
      "Fixed rules",
      "Company",
    ]);
  });

  it("answers as before when the host builds no brief", async () => {
    const none = memory({}, { brief: async () => null });
    expect(await ok(getAgentBrief, { agent: "juno" }, none)).toStrictEqual(JUNO);
  });

  it("leaves the brief out and reports the error when it fails to build", async () => {
    const errors: unknown[] = [];
    const ctx = memory(
      {},
      {
        brief: async () => {
          throw new Error("no brief");
        },
        onError: ({ error }) => errors.push(error),
      },
    );
    expect(await ok(getAgentBrief, { agent: "juno" }, ctx)).toStrictEqual(JUNO);
    expect(errors).toHaveLength(1);
  });

  it("keeps its description: only the output changed", () => {
    expect(TOOL_TEXTS.get_agent_brief).toEqual({
      title: "Get an agent's brief",
      description:
        "Company agent brief: one agent's role, job, weekly goal, metric, budget and skills, with its items on this week's plan. Call this before you work as one of the company's agents, or when the founder names an agent and asks about its work. Pass the agent's slug or name; get_company_context lists the team.",
    });
  });
});

describe("get_agent_brief with a broken agent file", () => {
  /** A Lumen copy with `agents/<slug>.md` for each entry: Juno's file under a new name, or a broken text. */
  async function folderWith(files: Record<string, string>): Promise<ToolContext> {
    const root = await lumenFolder();
    const agents = join(root, "upstairs/agents");
    const juno = await readFile(join(agents, "juno.md"), "utf8");
    for (const [slug, content] of Object.entries(files)) {
      const text = content === "broken" ? "Writes articles.\n" : juno.replace("Juno", content);
      await writeFile(join(agents, `${slug}.md`), text);
    }
    return testContext(new FolderStore(root));
  }

  function brokenAgent(slug: string): ToolResult {
    const path = `upstairs/agents/${slug}.md`;
    return refused(
      "broken_file",
      `${path} has a problem: the file must start with a --- line.`,
      brokenFix(path),
    );
  }

  it("names the broken file of the agent it looks for", async () => {
    // Lumen's only agent is broken, so the loaded team is empty.
    const ctx = await folderWith({ juno: "broken" });
    for (const agent of ["juno", "Juno", "  JUNO  "]) {
      const result = await getAgentBrief.call({ agent }, ctx);
      expect(result, agent).toEqual(brokenAgent("juno"));
      expect(JSON.stringify(result)).not.toContain("no agents");
    }
  });

  it("never says the team has no agents when an agent file is broken", async () => {
    const ctx = await folderWith({ juno: "broken" });
    for (const agent of ["nova", "Sam Lee"]) {
      const result = await getAgentBrief.call({ agent }, ctx);
      expect(result, agent).toEqual(brokenAgent("juno"));
      expect(JSON.stringify(result)).not.toContain("no agents");
    }
  });

  it("never offers another agent in place of a broken one", async () => {
    const ctx = await folderWith({ juno: "broken", nova: "Nova" });
    const result = await getAgentBrief.call({ agent: "juno" }, ctx);
    expect(result).toEqual(brokenAgent("juno"));
    expect(JSON.stringify(result)).not.toContain("Use one of");
    // The agent whose file loads still has its brief.
    expect((await ok(getAgentBrief, { agent: "Nova" }, ctx)).message).toBe(
      "Loaded the brief of Nova.",
    );
  });

  it("names the agent's own file, or else the first broken one", async () => {
    const ctx = await folderWith({ aria: "broken", juno: "broken", nova: "Nova" });
    expect(await getAgentBrief.call({ agent: "juno" }, ctx)).toEqual(brokenAgent("juno"));
    expect(await getAgentBrief.call({ agent: "zed" }, ctx)).toEqual(brokenAgent("aria"));
    expect(await getAgentBrief.call({ agent: "Sam Lee" }, ctx)).toEqual(brokenAgent("aria"));
  });
});

describe("get_card", () => {
  it("gives the card with its plan item, agent, company and decisions", async () => {
    expect(await ok(getCard, { card: "G07" })).toStrictEqual({
      card: {
        code: "G07",
        kind: "review",
        status: "open",
        date: "2026-11-07",
        title: "Blog draft is ready",
        text: "The draft on pricing for founders is ready for your read.",
        agent: "juno",
        plan_item: "P1",
        source: "run 2026-11-07",
      },
      plan_item: { ...P1, done: false },
      agent: { slug: "juno", name: "Juno", role: "growth-seo", goal: JUNO_GOAL },
      company: {
        name: "Lumen",
        offer: "Bookkeeping for small studios in Zürich, from €49 a month",
      },
      decisions: [D2, D1],
      message: "Loaded G07 with its context.",
    });
  });

  it("leaves out the plan item and the agent a card does not have", async () => {
    const body = await ok(getCard, { card: "P12" });
    expect(body.card).toStrictEqual({
      code: "P12",
      kind: "decision",
      status: "open",
      date: "2026-11-06",
      title: "Pick the first integration",
      text: "Search console or the repo first?",
      source: "guard",
    });
    expect(Object.hasOwn(body, "plan_item")).toBe(false);
    expect(Object.hasOwn(body, "agent")).toBe(false);
  });

  it("leaves out a plan item or an agent that is gone", async () => {
    const desk = (lumenState().desk ?? []).map((c) =>
      c.code === "G07" ? { ...c, agent: "nova", plan_item: "P9" } : c,
    );
    const body = await ok(getCard, { card: "G07" }, memory({ desk }));
    expect(body.card).toMatchObject({ agent: "nova", plan_item: "P9" });
    expect(Object.hasOwn(body, "plan_item")).toBe(false);
    expect(Object.hasOwn(body, "agent")).toBe(false);
  });

  it("gives a closed card too", async () => {
    const desk = (lumenState().desk ?? []).map((c) =>
      c.code === "P12" ? { ...c, status: "done" as const } : c,
    );
    expect((await ok(getCard, { card: "P12" }, memory({ desk }))).card).toMatchObject({
      status: "done",
    });
  });

  it("gives the 5 newest decisions", async () => {
    const decisions = Array.from({ length: 7 }, (_, i) => decision(i + 1, `2026-11-0${i + 1}`));
    const body = await ok(getCard, { card: "G07" }, memory({ decisions }));
    expect((body.decisions as { id: string }[]).map((d) => d.id)).toEqual([
      "D7",
      "D6",
      "D5",
      "D4",
      "D3",
    ]);
  });

  it("answers not_found for a card that is not on the desk", async () => {
    expect(await getCard.call({ card: "G99" }, memory())).toEqual(
      refused("not_found", "There is no card G99 on this desk.", NO_CARD_FIX),
    );
  });

  it("refuses a code that is not a card code", async () => {
    for (const code of ["g07", "7", "G7", "X07", "G00001"]) {
      expect((await getCard.call({ card: code }, memory())).status, code).toBe("invalid_input");
    }
  });
});
