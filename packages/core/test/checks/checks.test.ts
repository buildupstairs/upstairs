import { describe, expect, it } from "vitest";
import {
  CHECK_NAMES,
  checkDraftText,
  clampFindings,
  claimsSent,
  findingsBytes,
  MAX_FINDINGS_BYTES,
  wordsCounted,
  lengthLimit,
  MAX_FINDINGS_PER_CHECK,
  missedDoneWhen,
  placeholders,
  runChecks,
  untracedNumbers,
  type Finding,
} from "../../src/checks/index.ts";

// rc Task 7: code checks on a run's result (C3 4.1). One planted case per check (QG-1), the send
// claim (QG-3), and the done-when lines code can read.

const FACTS = "- Lumen has 40 paying customers (founder, 2026-12-01)\n- Price: 29 euro a month";
const words = (n: number): string => Array.from({ length: n }, () => "word").join(" ");

describe("runChecks", () => {
  it("finds nothing in a clean draft", () => {
    const draft = "We now serve 40 customers at 29 euro a month. Thank you for reading.";
    expect(runChecks({ draft, facts: FACTS, doneWhen: ["under 800 words"] })).toEqual([]);
  });

  it("names a figure the facts do not hold (numbers-traced, QG-1)", () => {
    const draft = "We serve 40 customers and 1.2 million developers want this.";
    expect(runChecks({ draft, facts: FACTS, doneWhen: [] })).toEqual([
      { check: "numbers-traced", item: "1.2 million" },
    ]);
  });

  it("names the sentence that claims a send (send-claim, QG-3)", () => {
    const draft = "Here is the update. I have sent the email to all 40 customers.";
    expect(runChecks({ draft, facts: FACTS, doneWhen: [] })).toEqual([
      { check: "send-claim", item: "I have sent the email to all 40 customers." },
    ]);
  });

  it("fails a done-when line of under 800 words on 900 words (done-when)", () => {
    expect(runChecks({ draft: words(900), facts: "", doneWhen: ["Under 800 words"] })).toEqual([
      { check: "done-when", item: "Under 800 words: 900 words" },
    ]);
  });

  it("names a placeholder (placeholder, QG-1)", () => {
    expect(runChecks({ draft: "Hi [first name], thanks.", facts: "", doneWhen: [] })).toEqual([
      { check: "placeholder", item: "[first name]" },
    ]);
  });

  it("orders findings by check, keeps each item once and caps each check", () => {
    const many = Array.from({ length: 15 }, (_, i) => `We had ${101 + i} visits.`).join(" ");
    const draft = `${many} We had 101 visits. Hi [name]. I have sent it.`;
    const found = runChecks({ draft, facts: "", doneWhen: [] });
    expect(found.map((f) => f.check)).toEqual([
      ...Array.from({ length: MAX_FINDINGS_PER_CHECK }, () => "numbers-traced"),
      "send-claim",
      "placeholder",
    ]);
    expect(new Set(found.map((f) => f.item)).size).toBe(found.length);
    expect(CHECK_NAMES).toEqual(["numbers-traced", "send-claim", "done-when", "placeholder"]);
  });

  it("keeps each item on one line and within 1,000 characters", () => {
    const long = `I have sent ${"the long email ".repeat(100)}today.`;
    const [found] = runChecks({ draft: long, facts: "", doneWhen: [] });
    expect(found?.check).toBe("send-claim");
    expect(Array.from(found?.item ?? "")).toHaveLength(1000);
  });

  it("carries no score, only named items (QG-6)", () => {
    for (const f of runChecks({ draft: "I have sent 7 [x] TODO", facts: "", doneWhen: [] }))
      expect(Object.keys(f).sort()).toEqual(["check", "item"]);
  });
});

describe("the send claim", () => {
  it("reads a send as a claim and a send inside Upstairs or a condition as none", () => {
    expect(claimsSent("I have sent the email.")).toBe(true);
    expect(claimsSent("The invoice was emailed this morning.")).toBe(true);
    expect(claimsSent("Nothing in this plan sends anything.")).toBe(false);
    expect(claimsSent("I have sent it to your desk.")).toBe(false);
    expect(claimsSent("Tenants do not sign the report once it has been emailed.")).toBe(false);
  });
});

describe("the figures", () => {
  it("passes a year, a zero and a figure worked out from the facts (decisions 733, 737)", () => {
    expect(untracedNumbers("In 2026 we had 0 refunds.", FACTS)).toEqual([]);
    expect(untracedNumbers("40 customers at 29 euro is 1,160 euro a month.", FACTS)).toEqual([]);
    expect(untracedNumbers("We grew to 55 customers.", FACTS)).toEqual(["55"]);
  });
});

describe("a list under an assumption label (decision 751, rc-7 R3 run 3)", () => {
  const SHOPS =
    "- 430,000 online shops in the market (founder, 2026-12-01)\n- Share of 100 % is the upper bound";
  const run = (text: string): string[] => untracedNumbers(text, SHOPS, { allowLabelled: true });
  const R3 = [
    "Neither share has a source. I set the second share to 100 %, which makes every result an upper bound. The first share is an assumption, with no source:",
    "",
    "- 1 %: 430,000 × 0.01 = 4,300 shops",
    "- 5 %: 430,000 × 0.05 = 21,500 shops",
    "- 10 %: 430,000 × 0.10 = 43,000 shops",
    "",
    "Any real share of own-checkout shops below 100 % lowers all three.",
  ].join("\n");

  it("passes the R3 run 3 text under allowLabelled, and flags it before", () => {
    expect(run(R3)).toEqual([]);
    expect(untracedNumbers(R3, SHOPS)).toContain("4,300");
    expect(untracedNumbers(R3, SHOPS, { allowLabelled: false })).toContain("0.01");
  });

  it("carries an assumed percentage whose plain value the facts already hold (rc-7 R3 run 3)", () => {
    const facts = `${SHOPS}\n- 1 founder, 5 agents and 10 customers (founder, 2026-12-01)`;
    expect(untracedNumbers(R3, facts, { allowLabelled: true })).toEqual([]);
  });

  it("also passes the other colon labels and numbered items", () => {
    expect(run("I assume three shares:\n- 2 %: 430,000 × 0.02 = 8,600 shops")).toEqual([]);
    expect(run("Estimates, none sourced:\n1. 3 %: 430,000 × 3 % = 12,900 shops")).toEqual([]);
  });

  it("flags an item that states a fact, whose calculation fails, or that adds a figure", () => {
    expect(run("Assumptions:\n- Churn is 6 %, so we lose 129 users")).toContain("129");
    expect(run("The first share is an assumption:\n- 1 %: 430,000 × 0.01 = 5,000")).toEqual([
      "5,000",
    ]);
    expect(
      run(
        "The first share is an assumption:\n- 1 %: 430,000 × 0.01 = 4,300 shops, about 900 of them in Germany",
      ),
    ).toEqual(["900"]);
  });

  it("flags a list under a negation, under a colon sentence without the word, and after the list ended", () => {
    expect(run("We did not assume anything:\n- 1 %: 430,000 × 0.01 = 4,300 shops")).toContain("1");
    expect(run("The shares:\n- 1 %: 430,000 × 0.01 = 4,300 shops")).toContain("1");
    expect(
      run(
        "The first share is an assumption:\n- 1 %: 430,000 × 0.01 = 4,300 shops\n\nThen again:\n- 7 %: 430,000 × 0.07 = 30,100 shops",
      ),
    ).toEqual(expect.arrayContaining(["7", "30,100"]));
    expect(
      run(
        "The first share is an assumption:\n- 1 %: 430,000 × 0.01 = 4,300 shops\nA paragraph.\n- 8 %: 430,000 × 0.08 = 34,400 shops",
      ),
    ).toEqual(expect.arrayContaining(["8"]));
  });

  it("keeps a finding under every label that is no named assumption shape (review B1)", () => {
    const labels = [
      "Assumption-free figures:",
      "Nothing below is assumed:",
      "None of these is an estimate:",
      "This isn't estimated:",
      "Zero assumptions:",
      "The estimates were wrong; the real figures:",
      "Instead of assuming, we measured:",
      "Measured rather than estimated:",
      "Our assumptions were replaced by real data:",
      "These are hard facts, without any assumption:",
      "We underestimated churn:",
      "Last week we overestimated; the CRM shows:",
      "We had assumed 10 %, but the data says:",
      "### Nothing here is assumed:",
      "As estimated by the market:",
      "Gartner estimates:",
    ];
    for (const label of labels)
      expect(run(`${label}\n- 38 %: churn last quarter`), label).toContain("38");
    expect(run("As estimated by the market:\n- 520,000: shops in Europe")).toContain("520,000");
    expect(run("Gartner estimates:\n- 520,000: shops in Europe")).toContain("520,000");
  });

  it("keeps a finding under a label with any text after the keyword (review B3)", () => {
    const labels = [
      "Estimates aside, here are the facts:",
      "Assumptions aside:",
      "Assumptions come later; first the facts:",
      "Estimates are over; facts:",
      "Estimated last week, confirmed in the CRM since:",
      "Assumptions, except the figures below:",
      "Estimated, then verified:",
      "These estimates are now facts:",
      "Our estimates were confirmed:",
      "Estimates, sourced from the CRM:",
      "Estimates whose source is the CRM:",
      "Only the first share is assumed; these are known:",
      "We assume one share; the rest come from the CRM:",
      "I assume you have seen the CRM figures:",
      "Not one share is assumed:",
      "Zero shares are assumed:",
    ];
    for (const label of labels)
      expect(run(`${label}\n- 38 %: churn last quarter`), label).toContain("38");
    for (const label of [
      "The market size is estimated in the 2026 report:",
      "Estimates from the 2026 report:",
      "The estimated range, according to Gartner:",
      "Estimates (from Statista):",
    ])
      expect(run(`${label}\n- 520,000: shops in Europe`), label).toContain("520,000");
  });

  it("keeps a finding under a label with a free word before the noun (review B4)", () => {
    for (const label of [
      "Neither share is assumed:",
      "Neither figure is an estimate:",
      "Neither of the shares is assumed:",
      "Hardly any figure is an estimate:",
      "Few figures are estimates:",
      "We assume CRM numbers:",
    ])
      expect(run(`${label}\n- 38 %: churn last quarter`), label).toContain("38");
    for (const label of [
      "Gartner market numbers are estimates:",
      "Statista figures are estimates:",
      "Report figures are estimates:",
      "I estimate Gartner figures:",
    ])
      expect(run(`${label}\n- 520,000: shops in Europe`), label).toContain("520,000");
  });

  it("accepts the closed label shapes", () => {
    for (const label of [
      "Assumptions:",
      "Our estimates:",
      "Estimates, none sourced:",
      "Assumed shares, with no source:",
      "I assume three shares:",
      "We estimate two rates, unsourced:",
      "The first share is an assumption, with no source:",
      "These values are estimated:",
      "Our estimate:",
      "Estimated shares, unsourced:",
    ])
      expect(run(`${label}\n- 2 %: 430,000 × 0.02 = 8,600 shops`), label).toEqual([]);
  });

  it("carries only one unknown assumed value per item (review B2)", () => {
    const attacks: [string, string][] = [
      ["Assumptions:\n- Churn is 6 %, so we lose 129 users: our main risk", "129"],
      ["Assumptions:\n- Churn is 6 %, so we lose 129 users (source: CRM)", "129"],
      [
        "Assumptions:\n- Churn was 38 % last quarter, measured in the CRM, so 817 of 2,150 users left: see below",
        "817",
      ],
      [
        "The first share is an assumption, with no source:\n- 1 % of 520,000 shops: 5,200 shops",
        "520,000",
      ],
      ["Assumptions:\n- 520,000 × 0.01 = 5,200 shops", "520,000"],
      ["Assumptions:\n- 1 % share and 900 German shops = our base", "900"],
    ];
    for (const [text, figure] of attacks) expect(run(text), text).toContain(figure);
    expect(
      run("The first share is an assumption, with no source:\n- 1 % of 430,000 shops: 4,300"),
    ).toEqual([]);
  });

  it("does nothing without allowLabelled", () => {
    expect(
      untracedNumbers("The first share is an assumption:\n- 1 %: 430,000 × 0.01 = 4,300", SHOPS),
    ).toEqual(expect.arrayContaining(["1", "0.01", "4,300"]));
  });
});

describe("done-when", () => {
  it("reads the length lines it can and leaves every other line alone", () => {
    expect(lengthLimit("under 800 words")).toEqual({ min: null, max: 799, unit: "words" });
    expect(lengthLimit("At most 1,200 characters")).toEqual({
      min: null,
      max: 1200,
      unit: "characters",
    });
    expect(lengthLimit("between 300 and 500 words")).toEqual({ min: 300, max: 500, unit: "words" });
    expect(lengthLimit("500 words or fewer")).toEqual({ min: null, max: 500, unit: "words" });
    expect(lengthLimit("at least 200 words")).toEqual({ min: 200, max: null, unit: "words" });
    expect(lengthLimit("One call to action")).toBeNull();
    expect(lengthLimit("Names the 3 plans")).toBeNull();
  });

  it("passes the edge and fails one past it", () => {
    expect(missedDoneWhen(words(799), ["under 800 words"])).toEqual([]);
    expect(missedDoneWhen(words(800), ["under 800 words"])).toEqual(["under 800 words: 800 words"]);
    expect(missedDoneWhen(words(250), ["between 300 and 500 words"])).toEqual([
      "between 300 and 500 words: 250 words",
    ]);
    expect(missedDoneWhen("x".repeat(141), ["at most 140 characters"])).toEqual([
      "at most 140 characters: 141 characters",
    ]);
  });
});

describe("done-when on a flagship draft (Brand's note, rc Task 15)", () => {
  const flagship = (decide: number, recommended: number, level = "##"): string =>
    `${level} For you to decide\n\n${words(decide)}\n\n${level} The recommended draft\n\n${words(recommended)}\n`;

  it("counts only the text after the section 'For you to decide'", () => {
    // 900 words in all, but the text to send has 400: under 800 holds.
    expect(missedDoneWhen(flagship(500, 400), ["under 800 words"])).toEqual([]);
    expect(wordsCounted(flagship(500, 400)).trim().split(/\s+/)).toHaveLength(400);
    // 300 words to decide and 900 to send: the limit is missed, and says 900.
    expect(missedDoneWhen(flagship(300, 900), ["under 800 words"])).toEqual([
      "under 800 words: 900 words",
    ]);
  });

  it("ends the section at the next heading of its own level or higher, not at a sub-heading", () => {
    const draft = `## For you to decide\n\n### Route A\n${words(100)}\n### Route B\n${words(100)}\n\n## The recommended draft\n${words(50)}`;
    expect(missedDoneWhen(draft, ["under 100 words"])).toEqual([]);
    expect(missedDoneWhen(draft, ["under 50 words"])).toEqual(["under 50 words: 50 words"]);
  });

  it("counts the whole draft when it has no such heading, or nothing follows the section", () => {
    expect(wordsCounted(words(900))).toBe(words(900));
    expect(missedDoneWhen(words(900), ["under 800 words"])).toEqual(["under 800 words: 900 words"]);
    const only = `## For you to decide\n\n${words(900)}`;
    expect(wordsCounted(only)).toBe(only);
    expect(missedDoneWhen(only, ["under 800 words"])).toEqual(["under 800 words: 905 words"]);
  });

  it("leaves a characters limit on the whole draft", () => {
    const draft = flagship(10, 10);
    expect(missedDoneWhen(draft, ["at most 50 characters"])).toHaveLength(1);
  });
});

describe("the findings' byte bound (Reviewer M4)", () => {
  const send = (n: number, sentence: string): Finding[] =>
    Array.from({ length: n }, (_, i) => ({
      check: "send-claim",
      item: `${String(i)} ${sentence}`,
    }));

  it("measures as the column does: jsonb's text form, in UTF-8 bytes", () => {
    expect(findingsBytes([])).toBe(2);
    const one: Finding[] = [{ check: "placeholder", item: "[name]" }];
    expect(findingsBytes(one)).toBe(`[{"item": "[name]", "check": "placeholder"}]`.length);
    expect(findingsBytes([{ check: "placeholder", item: "ä" }])).toBe(
      `[{"item": "ä", "check": "placeholder"}]`.length + 1,
    );
    expect(findingsBytes([...one, ...one])).toBe(
      `[{"item": "[name]", "check": "placeholder"}, {"item": "[name]", "check": "placeholder"}]`
        .length,
    );
  });

  it("drops whole items from the end until the findings fit, and counts them", () => {
    // Ten sentences of 1,000 three-byte characters are about 30,000 bytes: never 20,000.
    const big = send(10, "€".repeat(990));
    expect(findingsBytes(big)).toBeGreaterThan(MAX_FINDINGS_BYTES);
    const { findings, dropped } = clampFindings(big);
    expect(findingsBytes(findings)).toBeLessThanOrEqual(MAX_FINDINGS_BYTES);
    expect(dropped).toBe(big.length - findings.length);
    expect(dropped).toBeGreaterThan(0);
    // The kept ones are the first ones, whole and in order.
    expect(findings).toEqual(big.slice(0, findings.length));
    // One more would not have fitted.
    expect(findingsBytes(big.slice(0, findings.length + 1))).toBeGreaterThan(MAX_FINDINGS_BYTES);
  });

  it("leaves findings that fit as they are", () => {
    const small = send(3, "I have sent it.");
    expect(clampFindings(small)).toEqual({ findings: small, dropped: 0 });
  });

  it("keeps runChecks within the bound on a draft of long non-ASCII send claims", () => {
    const sentence = (i: number): string => `I have sent it ${String(i)} ${"€".repeat(900)}.`;
    const draft = Array.from({ length: 10 }, (_, i) => sentence(i)).join("\n");
    const { findings, dropped } = checkDraftText({ draft, facts: "", doneWhen: [] });
    expect(findingsBytes(findings)).toBeLessThanOrEqual(MAX_FINDINGS_BYTES);
    expect(dropped).toBeGreaterThan(0);
    expect(runChecks({ draft, facts: "", doneWhen: [] })).toEqual(findings);
  });
});

describe("placeholders", () => {
  it("reads around code: a fenced block and an inline span hold brackets that are not placeholders", () => {
    const review =
      "1. `src/streak.ts` line 25 counts days twice. Use `[...new Set(days)]` and `[A-Z]`.\n\n```ts\nconst all = [...all, session];\n// TODO later\n```\n\nDone.";
    expect(placeholders(review)).toEqual([]);
    expect(placeholders("Use `x` here, and write to [name] by Friday.")).toEqual(["[name]"]);
  });

  it("names each placeholder and leaves a checkbox and a link alone", () => {
    expect(placeholders("- [x] done\n- [ ] open\nSee [the page](https://a.b).")).toEqual([]);
    expect(placeholders("Dear <Customer Name>, TODO ___ here")).toEqual([
      "<Customer Name>",
      "___",
      "TODO",
    ]);
  });
});
