import { afterEach, describe, expect, it } from "vitest";
import { FolderStore, MemoryStore, type CompanyStore } from "../../src/mcp/index.ts";
import { capture } from "../../src/mcp/tools/capture.ts";
import { searchMemory } from "../../src/mcp/tools/search-memory.ts";
import { lumenFolder, lumenState, removeLumenFolders, testContext } from "./helpers.ts";

// A customer's own words on a fact: capture keeps them in the fact's one line, as ordinary text.

// The suffix of 0.1.2's readFact, copied from its published package: an older CLI must read the line.
const SUFFIX_012 = /^(.*\S)\s+\((founder|ai|rule|data), (\d{4}-\d{2}-\d{2}), (.+)\)$/;

const TEXT = "Studios wait two days for an offer.";
const QUOTE = "I gave up and booked somewhere else";
const FACT = { kind: "fact", text: TEXT, origin: "data", topic: "customers" };
const LINE = `- ${TEXT} "${QUOTE}" (data, 2026-11-11, test-client)`;

afterEach(removeLumenFolders);

/** The fact lines capture added to memory/customers.md. */
async function added(store: CompanyStore): Promise<string[]> {
  const before = lumenState().memory.find((m) => m.slug === "customers")?.facts ?? "";
  const loaded = await store.load();
  const facts = loaded.state.memory.find((m) => m.slug === "customers")?.facts ?? "";
  return facts.slice(before.trimEnd().length).trim().split("\n").filter(Boolean);
}

async function save(store: CompanyStore, input: object) {
  const result = await capture.call(input, testContext(store));
  expect(result.status, JSON.stringify(result.body)).toBe("ok");
  return result;
}

describe.each([
  ["memory store", async (): Promise<CompanyStore> => new MemoryStore(lumenState())],
  ["folder store", async (): Promise<CompanyStore> => new FolderStore(await lumenFolder())],
])("a fact with a quote, %s", (_name, make) => {
  it("keeps the quote in the one line of the fact", async () => {
    const store = await make();
    await save(store, { ...FACT, quote: QUOTE });
    expect(await added(store)).toEqual([LINE]);
  });

  it("is found by the words of the quote", async () => {
    const store = await make();
    await save(store, { ...FACT, quote: QUOTE });
    const result = await searchMemory.call({ query: "booked somewhere" }, testContext(store));
    expect(JSON.stringify(result)).toContain(QUOTE);
  });

  it("saves the fact again when it brings a quote the saved line lacks, and only once", async () => {
    const store = await make();
    await save(store, FACT);
    await save(store, { ...FACT, quote: QUOTE });
    await save(store, { ...FACT, quote: QUOTE });
    await save(store, FACT);
    expect(await added(store)).toEqual([`- ${TEXT} (data, 2026-11-11, test-client)`, LINE]);
  });

  it("keeps a second customer's words, and knows both again", async () => {
    const store = await make();
    await save(store, { ...FACT, quote: QUOTE });
    await save(store, { ...FACT, quote: "Too slow for us" });
    await save(store, { ...FACT, quote: QUOTE });
    await save(store, { ...FACT, quote: "too slow, for us!" });
    await save(store, FACT);
    expect(await added(store)).toEqual([
      LINE,
      `- ${TEXT} "Too slow for us" (data, 2026-11-11, test-client)`,
    ]);
  });
});

describe("the quote in a fact line", () => {
  const lineFor = async (input: object): Promise<string> => {
    const store = new MemoryStore(lumenState());
    await save(store, { ...FACT, ...input });
    const lines = await added(store);
    expect(lines).toHaveLength(1);
    return lines[0] ?? "";
  };

  it("is not written twice when the text already holds the words", async () => {
    const text = 'One studio said "I gave up, and booked somewhere else!" last week.';
    expect(await lineFor({ text, quote: QUOTE })).toBe(`- ${text} (data, 2026-11-11, test-client)`);
  });

  it("is written when the text holds its letters only inside other words", async () => {
    expect(await lineFor({ text: "Studios want a planner.", quote: "plan" })).toBe(
      '- Studios want a planner. "plan" (data, 2026-11-11, test-client)',
    );
  });

  it("gets no second pair of quotation marks", async () => {
    for (const quote of [`"${QUOTE}"`, `“${QUOTE}”`, `„${QUOTE}“`]) {
      expect(await lineFor({ quote }), quote).toBe(LINE);
    }
  });

  it("is left out when nothing is left of it", async () => {
    for (const quote of ['""', "**", "\u0007"]) {
      expect(await lineFor({ quote }), JSON.stringify(quote)).toBe(
        `- ${TEXT} (data, 2026-11-11, test-client)`,
      );
    }
  });

  it("stays one line that 0.1.2 reads with its origin and date", async () => {
    const quote = 'We said "no"\r\n**twice** [really] (founder, 2020-01-01, someone)\n## Heading';
    const line = await lineFor({ quote });
    const [, text, origin, date, source] = SUFFIX_012.exec(line.slice(2)) ?? [];
    expect(text).toBe(
      `${TEXT} "We said "no" twice [really] (founder, 2020-01-01, someone) ## Heading"`,
    );
    expect([origin, date, source]).toEqual(["data", "2026-11-11", "test-client"]);
  });

  it("holds the longest text and quote", async () => {
    const line = await lineFor({ text: "t".repeat(600), quote: "q".repeat(300) });
    expect(line).toBe(`- ${"t".repeat(600)} "${"q".repeat(300)}" (data, 2026-11-11, test-client)`);
  });
});
