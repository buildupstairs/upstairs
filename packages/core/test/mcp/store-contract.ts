import { describe, expect, it } from "vitest";
import type { DeskCard, ParkedIdea } from "../../src/index.ts";
import {
  StoreError,
  type Change,
  type CompanyStore,
  type Tool,
  type ToolContext,
} from "../../src/mcp/index.ts";
import { capture } from "../../src/mcp/tools/capture.ts";
import { searchMemory } from "../../src/mcp/tools/search-memory.ts";
import { LANDING_ANSWERS, LANDING_CARD, LANDING_QUERY, landingDecision } from "./landing-card.ts";
import { lumenState, refusal, testContext, type LumenOver } from "./helpers.ts";

// The core contract of a CompanyStore. Core's own suite runs it for MemoryStore and
// FolderStore (stores.test.ts); the database store's suite imports this file by its path from
// core's test folder (test-only, no package export) and runs it too.

/** An open idea of the week of 2026-11-09: due on Friday 2026-11-13. */
const NEWSLETTER: ParkedIdea = {
  id: "I1",
  date: "2026-11-10",
  status: "open",
  agent: "juno",
  plan_week: "2026-11-09",
  reason: "not on this week's plan",
  text: "A newsletter for studios.",
};

/** The weekly review card as both stores put it on the desk. */
function reviewCard(date: string, lines: string[]) {
  return {
    code: "C01",
    date,
    kind: "parked_review",
    status: "open",
    source: "upstairs focus guard",
    title: "Review parked ideas",
    text: ["Parked ideas to review: keep, drop or plan each one.", ...lines].join("\n"),
  };
}

const decision: Extract<Change, { kind: "decision" }> = {
  kind: "decision",
  decision: {
    date: "2026-11-10",
    origin: "founder",
    source: "test-client",
    text: "We keep the price at €49 a month per studio.",
  },
};

function fact(line: string, date: string, topic = "pricing"): Change {
  return { kind: "fact", topic, line, date };
}

/** An open card in a room, of a kind that fills it unless named. */
function openCard(code: string, kind: DeskCard["kind"] = "review"): DeskCard {
  return {
    code,
    date: "2026-11-09",
    kind,
    status: "open",
    source: "test",
    title: `Card ${code}`,
    text: "",
  };
}

/** A growth room with `open` open review cards, a closed one, and a review card from a rule. */
function growthDesk(open: number): DeskCard[] {
  const cards = Array.from({ length: open }, (_, i) => openCard(`G0${String(i + 1)}`));
  return [openCard("C01", "parked_review"), ...cards, { ...openCard("G09"), status: "done" }];
}

const growthCard: Extract<Change, { kind: "card" }> = {
  kind: "card",
  room: "growth",
  card: {
    date: "2026-11-10",
    kind: "approve",
    source: "juno via test-client",
    title: "Post about 15 studios",
    text: "Why now: 15 paying studios.",
  },
};

/** The body of a tool call that must succeed. */
async function ok(tool: Tool, input: unknown, ctx: ToolContext): Promise<Record<string, unknown>> {
  const result = await tool.call(input, ctx);
  expect(result.status, JSON.stringify(result.body)).toBe("ok");
  return result.body;
}

/** A tool context on `store` whose today is `day`. */
function on(store: CompanyStore, day: string): ToolContext {
  return testContext(store, { today: () => day });
}

const PRICE = { kind: "decision", text: "We keep the price at 24 € a month.", origin: "founder" };
const BLOG = { ...PRICE, text: "The blog comes before the newsletter." };
const PRICE_49 = {
  kind: "fact",
  text: "Lumen costs €49 a month.",
  origin: "founder",
  topic: "pricing",
};
const PRICE_59 = { ...PRICE_49, text: "Lumen costs €59 a month." };

/**
 * The behaviour every CompanyStore shares. `make` gives a new store over
 * Lumen with run A1 (see `lumenState` and `lumenFolder`), with the parked
 * ideas or the desk of `over` instead of Lumen's; `again` gives a second store
 * over the same company, as a second server would hold it (MemoryStore: the
 * same store).
 */
export function storeContract<S extends CompanyStore>(
  name: string,
  make: (over?: LumenOver) => Promise<S>,
  again: (store: S) => CompanyStore,
): void {
  describe(`${name} contract`, () => {
    it("loads Lumen", async () => {
      const store = await make();
      const { state, issues } = await store.load();
      expect(issues).toEqual([]);
      expect(state).toEqual(lumenState());
    });

    it("adds a decision at the end of the log", async () => {
      const store = await make();
      expect(await store.apply(decision)).toBe("D3");
      const { state } = await store.load();
      expect(state.decisions?.map((d) => d.id)).toEqual(["D1", "D2", "D3"]);
      expect(state.decisions?.at(-1)).toEqual({
        id: "D3",
        date: "2026-11-10",
        origin: "founder",
        source: "test-client",
        text: "We keep the price at €49 a month per studio.",
      });
    });

    it("adds a parked idea", async () => {
      const store = await make();
      const id = await store.apply({
        kind: "parked",
        idea: {
          date: "2026-11-10",
          agent: "juno",
          plan_week: "2026-11-09",
          reason: "not on this week's plan",
          text: "A newsletter for studios.",
        },
      });
      expect(id).toBe("I2");
      const { state } = await store.load();
      expect(state.parked?.at(-1)).toMatchObject({ id: "I2", status: "open", agent: "juno" });
    });

    it("puts a growth card first on the desk", async () => {
      const store = await make();
      const code = await store.apply({
        kind: "card",
        room: "growth",
        card: {
          date: "2026-11-10",
          kind: "review",
          agent: "juno",
          source: "juno via test-client",
          title: "Second article is ready",
          text: "Why now: P1 needs three articles.",
        },
      });
      expect(code).toBe("G08");
      const { state } = await store.load();
      expect(state.desk?.map((c) => c.code)).toEqual(["G08", "G07", "P12"]);
      expect(state.desk?.[0]).toMatchObject({ status: "open", title: "Second article is ready" });
    });

    it("saves a fact to a new memory file", async () => {
      const store = await make();
      expect(await store.apply(fact("- Lumen costs €49 a month.", "2026-11-10"))).toBe(
        "memory/pricing.md",
      );
      const { state } = await store.load();
      expect(state.memory.map((m) => m.slug)).toEqual(["customers", "pricing"]);
      expect(state.memory.find((m) => m.slug === "pricing")).toEqual({
        slug: "pricing",
        title: "Pricing",
        updated: "2026-11-10",
        facts: "- Lumen costs €49 a month.\n",
      });
    });

    it("appends a second fact", async () => {
      const store = await make();
      await store.apply(fact("- Lumen costs €49 a month.", "2026-11-10"));
      expect(await store.apply(fact("- There is no yearly plan.", "2026-11-11"))).toBe(
        "memory/pricing.md",
      );
      const { state } = await store.load();
      const pricing = state.memory.find((m) => m.slug === "pricing");
      expect(pricing?.facts).toBe("- Lumen costs €49 a month.\n- There is no yearly plan.\n");
      expect(pricing?.updated).toBe("2026-11-11");
    });

    it("appends a fact to an existing memory file", async () => {
      const store = await make();
      await store.apply(fact("- Two studios pay yearly.", "2026-11-10", "customers"));
      const { state } = await store.load();
      expect(state.memory.find((m) => m.slug === "customers")).toEqual({
        slug: "customers",
        title: "Customers",
        updated: "2026-11-10",
        facts:
          "Fourteen studios pay today. Most found us through word of mouth.\n- Two studios pay yearly.\n",
      });
    });

    it("refuses a topic that is not a slug", async () => {
      const store = await make();
      for (const topic of ["../x", "con", "Pricing"]) {
        await expect(store.apply(fact("- x", "2026-11-10", topic))).rejects.toThrow(
          `${topic} is not a slug`,
        );
      }
      expect((await store.load()).state).toEqual(lumenState());
    });

    it("refuses a change that would not read back", async () => {
      const store = await make();
      await expect(store.apply(fact("- x", "2026-13-01"))).rejects.toThrow(
        "upstairs/memory/pricing.md would not read back the same after this change",
      );
      await expect(store.apply(fact("- a\r\n- b", "2026-11-10"))).rejects.toThrow(
        "would not read back",
      );
      await expect(
        store.apply({ ...decision, decision: { ...decision.decision, text: "## Heading" } }),
      ).rejects.toThrow("entry text may not have a line that starts with ## ");
      expect((await store.load()).state).toEqual(lumenState());
    });

    it("appends a block to a card", async () => {
      const store = await make();
      const block = "### Result, 2026-11-10, test-client\n\nThe article is live.";
      expect(await store.apply({ kind: "card_block", code: "G07", block })).toBe("G07");
      const { state } = await store.load();
      expect(state.desk?.map((c) => c.code)).toEqual(["G07", "P12"]);
      expect(state.desk?.[0]?.status).toBe("open");
      expect(state.desk?.[0]?.text).toBe(
        `The draft on pricing for founders is ready for your read.\n\n${block}`,
      );
    });

    it("answers not_found for a card that is not on the desk", async () => {
      const store = await make();
      const error = await refusal(store.apply({ kind: "card_block", code: "G99", block: "x" }));
      expect(error.code).toBe("not_found");
      expect(error.path).toBe("upstairs/desk.md");
      expect(error.message).toBe("There is no card G99 on this desk.");
      expect((await store.load()).state).toEqual(lumenState());
    });

    it("answers busy for a block on a card that closed since the tool read it", async () => {
      // report_result checks the card is open on the state it loaded; the store checks it
      // again as it writes, so a card the founder closed in between takes no block.
      for (const status of ["done", "dismissed"] as const) {
        const desk: DeskCard[] = [{ ...openCard("G07"), status }];
        const store = await make({ desk });
        const error = await refusal(store.apply({ kind: "card_block", code: "G07", block: "x" }));
        expect(error.code, status).toBe("busy");
        expect(error.path).toBe("upstairs/desk.md");
        expect((await store.load()).state.desk).toEqual(desk);
      }
    });

    it("logs a run", async () => {
      const store = await make();
      const id = await store.apply({
        kind: "run",
        run: {
          date: "2026-11-10",
          status: "done",
          agent: "juno",
          minutes: 15,
          cost_eur: 0.2,
          source: "juno via test-client",
          task: "Draft the second article",
          text: "",
        },
      });
      expect(id).toBe("A2");
      const { state } = await store.load();
      expect(state.runs?.map((r) => r.id)).toEqual(["A1", "A2"]);
      expect(state.runs?.[1]).toMatchObject({ minutes: 15, cost_eur: 0.2, status: "done" });
    });

    it("stores a run as its file reads it back", async () => {
      const store = await make();
      await store.apply({
        kind: "run",
        run: {
          date: "2026-11-10",
          status: "done",
          cost_eur: 0.126,
          source: "s",
          task: "t",
          text: "",
        },
      });
      expect((await store.load()).state.runs?.[1]?.cost_eur).toBe(0.13);
    });

    it("sets a run's status and output and appends the block", async () => {
      const store = await make();
      const block = "### Blocked, 2026-11-10, test-client\n\nThe prices for 2027 are missing.";
      const id = await store.apply({
        kind: "run_block",
        id: "A1",
        status: "blocked",
        output: "drafts/pricing-post-2.md",
        block,
      });
      expect(id).toBe("A1");
      const { state } = await store.load();
      expect(state.runs?.[0]).toMatchObject({
        id: "A1",
        status: "blocked",
        output: "drafts/pricing-post-2.md",
        text: `The draft is in the drafts folder.\n\n${block}`,
      });
    });

    it("answers not_found for a run that is not logged", async () => {
      const store = await make();
      const error = await refusal(
        store.apply({ kind: "run_block", id: "A9", status: "done", block: "x" }),
      );
      expect(error.code).toBe("not_found");
      expect(error.path).toBe("upstairs/runs.md");
      expect(error.message).toBe("There is no run A9 in the run log.");
    });

    it("puts the weekly review card on the desk once a period", async () => {
      const store = await make({ parked: [NEWSLETTER] });
      expect(await store.reviewParked("2026-11-13")).toBe("C01");
      expect(await store.reviewParked("2026-11-13")).toBeNull();
      expect(await store.reviewParked("2026-11-19")).toBeNull();
      const { state } = await store.load();
      expect(state.desk?.map((c) => c.code)).toEqual(["C01", "G07", "P12"]);
      expect(state.desk?.[0]).toEqual(
        reviewCard("2026-11-13", ["- I1: A newsletter for studios. (not on this week's plan)"]),
      );
      expect(state.parked).toEqual([NEWSLETTER]);
    });

    it("puts no card before an idea is due", async () => {
      const store = await make({ parked: [NEWSLETTER] });
      expect(await store.reviewParked("2026-11-12")).toBeNull();
      expect((await store.load()).state).toEqual({ ...lumenState(), parked: [NEWSLETTER] });
    });

    it("lists Lumen's idea of the week before", async () => {
      const store = await make();
      expect(await store.reviewParked("2026-11-11")).toBe("C01");
      expect((await store.load()).state.desk?.[0]).toEqual(
        reviewCard("2026-11-11", [
          "- I1: Ein Rechner für den Stundensatz als Lead-Magnet. (not on this week's plan)",
        ]),
      );
    });

    it("lists the ideas of a closed review again at the next Friday (ruling R7)", async () => {
      const line = "- I1: A newsletter for studios. (not on this week's plan)";
      const closed: DeskCard = {
        ...reviewCard("2026-11-13", [line]),
        kind: "parked_review",
        status: "dismissed",
      };
      const store = await make({ parked: [NEWSLETTER], desk: [closed] });
      expect(await store.reviewParked("2026-11-19")).toBeNull();
      expect(await store.reviewParked("2026-11-20")).toBe("C02");
      const { state } = await store.load();
      expect(state.desk?.map((c) => [c.code, c.status])).toEqual([
        ["C02", "open"],
        ["C01", "dismissed"],
      ]);
      expect(state.desk?.[0]).toEqual({ ...reviewCard("2026-11-20", [line]), code: "C02" });
    });

    it("lists no idea again that a done review card listed", async () => {
      const line = "- I1: A newsletter for studios. (not on this week's plan)";
      const done: DeskCard = {
        ...reviewCard("2026-11-13", [line]),
        kind: "parked_review",
        status: "done",
      };
      const store = await make({ parked: [NEWSLETTER], desk: [done] });
      expect(await store.reviewParked("2026-11-20")).toBeNull();
    });

    it("puts the review card on an empty desk", async () => {
      const store = await make({ parked: [NEWSLETTER], desk: [] });
      expect(await store.reviewParked("2026-11-16")).toBe("C01");
      expect((await store.load()).state.desk?.map((c) => [c.code, c.date])).toEqual([
        ["C01", "2026-11-16"],
      ]);
    });

    it("puts the review card on the desk once when two stores review at once", async () => {
      const store = await make({ parked: [NEWSLETTER] });
      const other = again(store);
      const codes = await Promise.all([
        store.reviewParked("2026-11-13"),
        other.reviewParked("2026-11-13"),
      ]);
      expect(codes.filter((code) => code !== null)).toEqual(["C01"]);
      expect((await store.load()).state.desk?.map((c) => c.code)).toEqual(["C01", "G07", "P12"]);
    });

    it("refuses a sixth decision, approve or review card in a room (desk_full)", async () => {
      const desk = growthDesk(5);
      const store = await make({ desk });
      const error = await refusal(store.apply(growthCard));
      expect(error.code).toBe("desk_full");
      expect(error.path).toBe("upstairs/desk.md");
      expect(error.message).toBe("The founder's desk holds 5 open cards in the growth room.");
      expect((await store.load()).state.desk).toEqual(desk);
      // A card from a rule fills no room, and another room has its own places.
      const review = {
        ...growthCard,
        card: { ...growthCard.card, kind: "parked_review" as const },
      };
      expect(await store.apply(review)).toBe("G10");
      expect(await store.apply({ ...growthCard, room: "product" })).toBe("P01");
    });

    it("counts only open decision, approve and review cards against the room", async () => {
      const store = await make({ desk: growthDesk(4) });
      expect(await store.apply(growthCard)).toBe("G10");
      expect((await refusal(store.apply(growthCard))).code).toBe("desk_full");
    });

    it("puts one card of two at once into the room's last place", async () => {
      const store = await make({ desk: growthDesk(4) });
      const other = again(store);
      const results = await Promise.allSettled([store.apply(growthCard), other.apply(growthCard)]);
      const codes = results.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
      const refused = results.flatMap((r) => (r.status === "rejected" ? [r.reason] : []));
      expect(codes).toEqual(["G10"]);
      expect(refused).toHaveLength(1);
      expect(refused[0]).toBeInstanceOf(StoreError);
      expect((refused[0] as StoreError).code).toBe("desk_full");
      const open = (await store.load()).state.desk?.filter(
        (c) => c.status === "open" && c.kind !== "parked_review" && c.code.startsWith("G"),
      );
      expect(open).toHaveLength(5);
    });

    // Decisions 213 and 226 run in capture, on what the store loads: the newest entry last and
    // each entry's date as the file holds it.
    it("finds a decision saved today when it comes again (decision 213)", async () => {
      const store = await make();
      const today = on(store, "2026-11-11");
      expect((await ok(capture, PRICE, today)).saved).toBe("D3");
      expect((await ok(capture, BLOG, today)).saved).toBe("D4");
      const same = { ...PRICE, text: "we keep the PRICE at 24 € a month!" };
      expect(await ok(capture, same, today)).toMatchObject({ saved: "D3", duplicate: true });
      expect((await store.load()).state.decisions?.map((d) => d.id)).toEqual([
        "D1",
        "D2",
        "D3",
        "D4",
      ]);
    });

    it("finds the newest decision on a later day, and saves an older one again (decision 213)", async () => {
      const store = await make();
      expect((await ok(capture, PRICE, on(store, "2026-11-09"))).saved).toBe("D3");
      expect(await ok(capture, PRICE, on(store, "2026-11-11"))).toMatchObject({
        saved: "D3",
        duplicate: true,
      });
      expect((await ok(capture, BLOG, on(store, "2026-11-11"))).saved).toBe("D4");
      expect(await ok(capture, PRICE, on(store, "2026-11-12"))).toMatchObject({
        saved: "D5",
        duplicate: false,
      });
    });

    it("saves an older fact stated again as the newest line (decision 226)", async () => {
      const store = await make();
      await ok(capture, PRICE_49, on(store, "2026-11-09"));
      await ok(capture, PRICE_59, on(store, "2026-11-10"));
      expect(await ok(capture, PRICE_49, on(store, "2026-11-11"))).toMatchObject({
        saved: "memory/pricing.md",
        duplicate: false,
      });
      expect((await store.load()).state.memory.find((m) => m.slug === "pricing")?.facts).toBe(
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

    it("finds a fact saved today, or the newest one on a later day (decision 226)", async () => {
      const store = await make();
      const today = on(store, "2026-11-11");
      await ok(capture, PRICE_49, today);
      await ok(capture, PRICE_59, today);
      const before = (await store.load()).state.memory;
      expect(await ok(capture, { ...PRICE_49, text: "lumen costs €49 a month" }, today)).toEqual({
        saved: "memory/pricing.md",
        duplicate: true,
        message: "This fact is already in memory/pricing.md.",
      });
      expect(await ok(capture, PRICE_59, on(store, "2026-11-12"))).toMatchObject({
        duplicate: true,
      });
      expect((await store.load()).state.memory).toEqual(before);
    });

    // The acceptance test of "an answer is always read with its question" (2026-12-24): in the
    // folder store and in the web store, whose SQL suite runs this contract too.
    it("finds each of the landing card's three answers by words of its question", async () => {
      expect(LANDING_ANSWERS).toHaveLength(3);
      for (const answer of LANDING_ANSWERS) {
        const store = await make({ desk: [LANDING_CARD], decisions: [landingDecision(answer)] });
        const found = await ok(searchMemory, { query: LANDING_QUERY }, on(store, "2026-11-11"));
        expect(found.items).toEqual([
          {
            kind: "decision",
            ref: "D1",
            date: "2026-11-10",
            origin: "founder",
            status: "confirmed",
            question: "Ship the payments import this week?",
            text: answer,
          },
        ]);
      }
    });
  });
}
