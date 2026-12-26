import type { ParkedIdea, Run } from "@upstairs/core";
import { describe, expect, it } from "vitest";
import { copy } from "../src/copy.ts";
import {
  goalWords,
  matchWords,
  namesId,
  place,
  readStems,
  tooGeneral,
  topic,
  type Change,
} from "../src/week-match.ts";

// The rules of `npx upstairs week`: what belongs to which plan item, and how sure that is.

let count = 0;
const NOON = new Date(2026, 11, 23, 12).getTime() / 1000;

function change(subject: string, more: Partial<Change> = {}): Change {
  const id = `c${++count}`;
  return { id, subject, files: [], time: NOON, own: false, ...more };
}

function run(task: string, more: Partial<Run> = {}): Run {
  const id = `A${++count}`;
  return { id, date: "2026-12-22", status: "done", source: "codex", task, text: "", ...more };
}

function idea(id: string, text: string, more: Partial<ParkedIdea> = {}): ParkedIdea {
  const base = { date: "2026-12-21", status: "open", plan_week: "2026-12-21" } as const;
  return { id, text, reason: "not on this week's plan", ...base, ...more };
}

const matched = (goal: string, subject: string, files: string[] = []): string[] =>
  matchWords(goalWords(goal), readStems({ subject, files })).words;

describe("matching by words", () => {
  it.each([
    ["Ship the pricing page", "feat: new price table", ["pricing"]],
    ["More signups", "fix sign-up form", ["signups"]],
    ["Make sign-up work on a phone", "fix: email field zooms the page on phones", ["phone"]],
    ["Send invoices by email", "feat: send the invoice", ["send", "invoices"]],
  ])("%s: %s", (goal, subject, words) => {
    expect(matched(goal, subject)).toEqual(words);
  });

  it("reads file names, also in camel case", () => {
    expect(matched("Improve onboarding", "tweak", ["src/OnboardingFlow.tsx"])).toEqual([
      "onboarding",
    ]);
  });

  it.each([
    ["Talk to customers", "feat: customer export"],
    ["Get the first 10 founders set up", "feat: 10 rows first"],
    ["Publish three onboarding articles", "chore: publish the package"],
    ["Send invoices by email", "fix: send the form twice"],
    ["Make sign-up work on a phone", "feat: sign the bundle"],
    ["Rechnungen und Angebote für Kunden", "Login und Logout für das Portal"],
    ["Add the new page", "add new page"],
    ["Publish after one run each of the two tests", "fix: ask after each run, one at a time"],
    ["Read every answer, but only once", "keep only what each founder says, and read it again"],
    ["Finish before Monday, December 28", "docs: the plan from Monday 21 December 2026"],
    ["Plan for 2026", "docs: what 2026 brings"],
  ])("prefers a miss: %s, %s", (goal, subject) => {
    expect(matched(goal, subject)).toEqual([]);
  });

  it("takes weak words only when the message has two of them", () => {
    expect(matched("Talk to customers", "notes from the customer talks")).toEqual([
      "talk",
      "customers",
    ]);
  });

  it("asks more of a long text, which has a word in common with anything", () => {
    const long =
      "A calculator for the hourly rate with currency, taxes, holidays and a printable summary";
    expect(matched(long, "fix: currency symbol")).toEqual([]);
    expect(matched(long, "feat: hourly rate calculator")).toEqual(["calculator", "hourly", "rate"]);
  });

  it("knows a text whose words say nothing alone", () => {
    expect(tooGeneral(goalWords("Talk to 5 customers"))).toBe(true);
    expect(tooGeneral(goalWords("Call the bakery"))).toBe(false);
  });
});

describe("namesId", () => {
  it.each([
    "feat(P3): pdf",
    "feat(web, P3): pdf",
    "P3: pdf",
    "P3 pdf",
    "pdf [P3]",
    "pdf for P3.",
    "P1/P3 pdf",
  ])("%s", (subject) => {
    expect(namesId(subject, "P3")).toBe(true);
  });
  // P3 is a priority too, and a certain match must be certain.
  it.each([
    "docs: no P3 bug left",
    "P3 bug in login",
    "fix (P3 issue)",
    "found a P3",
    "feat(P30): pdf",
    "MP3 player",
    "P3.2 pdf",
    "p3 pdf",
    "foo-P3x",
    "step P3-4",
  ])("not %s", (subject) => {
    expect(namesId(subject, "P3")).toBe(false);
  });
});

// The rule in AGENTS.md tells an assistant to write exactly these two forms (0.1.5, text 4).
it("knows the two forms that the rule on commits names", () => {
  const rule = copy.generated
    .rules(30, "2026-11-09", "", ".agents/skills")
    .find((r) => r.startsWith("When you commit work"));
  const forms = [...(rule ?? "").matchAll(/`([^`]*P2[^`]*)`/g)].map((m) => m[1] ?? "");
  expect(forms).toEqual(["feat(P2): write the invoice PDF", "(for P2)"]);
  for (const form of [forms[0] ?? "", `Write the invoice PDF ${forms[1] ?? ""}`])
    expect(namesId(form, "P2")).toBe(true);
});

describe("place", () => {
  const items = [
    topic("P1", "Make sign-up work on a phone"),
    topic("P2", "Send invoices by email"),
  ];

  it("keeps the three grades apart", () => {
    const named = change("feat(P2): write the PDF");
    const guess = change("feat: invoice totals");
    const other = change("feat: dark mode");
    const logged = run("wrote the mail", { plan_item: "P2" });
    const placed = place({ items, ideas: [], changes: [guess, other, named], runs: [logged] });
    const p2 = placed.items[1];
    expect(p2?.logged).toEqual([logged]);
    expect(p2?.named).toEqual([named]);
    expect(p2?.guesses.map((g) => [g.change, g.words])).toEqual([[guess, ["invoices"]]]);
    expect(placed.rest).toEqual([other]);
    expect([placed.total, placed.named, placed.guessed]).toEqual([3, 1, 1]);
  });

  it("puts a change that names two items on both and counts it once", () => {
    const both = change("feat(P1, P2): form");
    const placed = place({ items, ideas: [], changes: [both], runs: [] });
    expect(placed.items.map((i) => i.named)).toEqual([[both], [both]]);
    expect([placed.total, placed.named]).toEqual([1, 1]);
  });

  it("guesses for a run that names no item of this plan, and never calls that a report", () => {
    const near = run("Invoice layout");
    const far = run("Logo", { plan_item: "P9" });
    const placed = place({ items, ideas: [], changes: [], runs: [near, far] });
    expect(placed.items[1]?.logged).toEqual([]);
    expect(placed.items[1]?.loggedGuesses).toEqual([near]);
    expect(placed.restLogged).toEqual([far]);
  });

  it("leaves out what only touches upstairs/, unless it names an item", () => {
    const own = change("park the invoice idea", { own: true });
    const named = change("plan(P2): note", { own: true });
    const placed = place({ items, ideas: [], changes: [own, named], runs: [] });
    expect(placed.items[1]?.named).toEqual([named]);
    expect([placed.total, placed.rest]).toEqual([1, []]);
  });

  it("finds a parked idea that was built, and leaves it off the plan", () => {
    const dark = change("feat: dark mode");
    const byId = change("feat(I2): colours");
    const ideas = [idea("I1", "Dark mode for the app"), idea("I2", "A webinar for studios")];
    const placed = place({ items, ideas, changes: [dark, byId], runs: [] });
    expect(placed.rest).toEqual([dark, byId]);
    expect(placed.parked.map((p) => [p.idea.id, p.named, p.guesses.map((g) => g.change)])).toEqual([
      ["I1", [], [dark]],
      ["I2", [byId], []],
    ]);
  });

  it("takes a word that stands in many of the week's changes only with a second one", () => {
    const plan = [topic("P1", "Put the Desk and the landing online")];
    const often = Array.from({ length: 30 }, (_, i) => change(`fix(web): Desk detail ${i}`));
    const others = Array.from({ length: 30 }, (_, i) => change(`chore: other ${i}`));
    const both = change("feat: Desk link on the landing");
    const landing = change("feat: landing texts");
    const changes = [...often, ...others, both, landing];
    const placed = place({ items: plan, ideas: [], changes, runs: [] });
    expect(placed.items[0]?.guesses.map((g) => g.change)).toEqual([both, landing]);
    expect(placed.items[0]?.general).toBe(false);
    const name = place({ items: [topic("P1", "Desk")], ideas: [], changes: often, runs: [] });
    expect([name.guessed, name.items[0]?.general]).toEqual([0, true]);
  });

  it("still matches a word that most of a small week is about", () => {
    const made = ["invoice pdf", "invoice mail", "invoice total", "logo", "footer"].map((s) =>
      change(s),
    );
    expect(place({ items, ideas: [], changes: made, runs: [] }).items[1]?.guesses).toHaveLength(3);
  });

  it.each([
    ["is closed", idea("I1", "Dark mode", { status: "dropped" }), change("feat: dark mode")],
    ["came after the work", idea("I1", "Dark mode", { date: "2026-12-24" }), change("dark mode")],
    ["only shares a file name", idea("I1", "Webinar"), change("tidy", { files: ["webinar.ts"] })],
    ["is on the plan by id", idea("I1", "Dark mode"), change("feat(P1): dark mode")],
  ])("names no parked idea when it %s", (_why, parked, made) => {
    expect(place({ items, ideas: [parked], changes: [made], runs: [] }).parked).toEqual([]);
  });

  it("puts features before upkeep, among equal guesses and beside the plan", () => {
    const names = ["docs: logo", "logo rules", "fix: logo", "feat(web)!: logo", "chore(x): logo"];
    const sorted = [names[3], names[1], names[2], names[0], names[4]];
    const changes = names.map((s) => change(s));
    const beside = place({ items, ideas: [], changes, runs: [] });
    expect(beside.rest.map((r) => r.subject)).toEqual(sorted);
    const on = place({ items: [topic("P1", "Logo")], ideas: [], changes, runs: [] });
    expect(on.items[0]?.guesses.map((g) => g.change.subject)).toEqual(sorted);
  });

  it("puts a guess by its own word before one that weak words fill up", () => {
    const vague = change("feat: ask founders", { files: ["script.ts"] });
    const near = change("feat: script for the week");
    const docs = change("docs: script for founders");
    const script = [topic("P1", "Finish the script for founders")];
    const placed = place({ items: script, ideas: [], changes: [vague, docs, near], runs: [] });
    expect(placed.items[0]?.guesses.map((g) => g.change)).toEqual([near, vague, docs]);
  });

  it("takes the idea over the item when it fits the change better", () => {
    const made = change("feat: webinar by email");
    const parked = [idea("I1", "A webinar with email invites")];
    const placed = place({ items, ideas: parked, changes: [made], runs: [] });
    expect(placed.rest).toEqual([made]);
    expect(placed.parked).toHaveLength(1);
  });
});
