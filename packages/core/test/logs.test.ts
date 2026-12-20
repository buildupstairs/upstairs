import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  addCard,
  addParked,
  appendDecision,
  parseDecisions,
  parseDesk,
  parseParked,
  renderDecisions,
  renderDesk,
  renderParked,
  type Result,
} from "../src/index.ts";

const dir = new URL("./fixtures/lumen/upstairs/", import.meta.url);
const read = (name: string): string => readFileSync(new URL(name, dir), "utf8");

function value<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return result.value;
}
function issues<T>(result: Result<T>): { path: string; message: string }[] {
  if (result.ok) throw new Error("expected issues");
  return result.issues;
}

describe("logs", () => {
  it("round-trips every log fixture", () => {
    const d = read("decisions.md");
    expect(renderDecisions(value(parseDecisions(d, "decisions.md")))).toBe(d);
    const p = read("parked.md");
    expect(renderParked(value(parseParked(p, "parked.md")))).toBe(p);
    const k = read("desk.md");
    expect(renderDesk(value(parseDesk(k, "desk.md")))).toBe(k);
  });

  it("round-trips a connection card, as it does a replace card", () => {
    const text = [
      "# Desk",
      "",
      "## C03 · 2026-11-24 · connection",
      "status: open",
      "source: integration github",
      "",
      "**Sign in to GitHub again**",
      "",
      "Upstairs cannot read your GitHub numbers any more.",
      "",
    ].join("\n");
    const cards = value(parseDesk(text, "desk.md"));
    expect(cards[0]?.kind).toBe("connection");
    expect(renderDesk(cards)).toBe(text);
  });

  it("parses a file with CRLF and a BOM the same way", () => {
    const d = read("decisions.md");
    const messy = "\uFEFF" + d.replace(/\n/g, "\r\n");
    expect(value(parseDecisions(messy, "d.md"))).toEqual(value(parseDecisions(d, "d.md")));
  });

  it("keeps umlauts, euro signs and emoji", () => {
    const text = "Preis bleibt bei 24 € 🙂 für Gründer";
    const list = value(
      appendDecision([], { date: "2026-11-08", origin: "founder", source: "chat", text }),
    );
    const back = value(parseDecisions(renderDecisions(list), "d.md"));
    expect(back[0]?.text).toBe(text);
  });

  it("refuses an ai decision without founder confirmation", () => {
    const r = appendDecision([], { date: "2026-11-08", origin: "ai", source: "run", text: "x" });
    expect(issues(r)[0]?.message).toBe("an ai decision needs confirmed: founder (principle 4)");
  });

  it("refuses an ai decision without confirmation in a hand-edited file", () => {
    const text = "# Decisions\n\n## D1 · 2026-11-08 · ai\nsource: run\n\nx\n";
    expect(issues(parseDecisions(text, "upstairs/decisions.md"))[0]?.message).toContain(
      "an ai decision needs confirmed: founder (principle 4)",
    );
  });

  it.each([
    ["rule", "a rule decision needs confirmed: founder (principle 4)"],
    ["data", "a data decision needs confirmed: founder (principle 4)"],
  ] as const)("refuses a %s decision without founder confirmation", (origin, message) => {
    const r = appendDecision([], { date: "2026-11-08", origin, source: "guard", text: "x" });
    expect(issues(r)[0]?.message).toBe(message);
    const text = `# Decisions\n\n## D1 · 2026-11-08 · ${origin}\nsource: guard\n\nx\n`;
    expect(issues(parseDecisions(text, "upstairs/decisions.md"))).toEqual([
      { path: "upstairs/decisions.md", message: `D1: ${message}` },
    ]);
    const unconfirmed = { id: "D1", date: "2026-11-08", origin, source: "guard", text: "x" };
    expect(() => renderDecisions([unconfirmed])).toThrow(`D1: ${message}`);
    const confirmed = value(
      appendDecision([], {
        date: "2026-11-08",
        origin,
        source: "guard",
        confirmed: "founder",
        text: "x",
      }),
    );
    expect(value(parseDecisions(renderDecisions(confirmed), "d.md"))).toEqual(confirmed);
  });

  it("numbers decisions in order", () => {
    const list = value(parseDecisions(read("decisions.md"), "d.md"));
    const next = value(
      appendDecision(list, {
        date: "2026-11-08",
        origin: "rule",
        source: "guard",
        confirmed: "founder",
        text: "t",
      }),
    );
    expect(next.map((d) => d.id)).toEqual(["D1", "D2", "D3"]);
  });

  it("refuses entry text with a heading line", () => {
    const r = appendDecision([], {
      date: "2026-11-08",
      origin: "founder",
      source: "chat",
      text: "a\n## D9 · 2026-11-08 · founder\nb",
    });
    expect(issues(r)[0]?.message).toBe("entry text may not have a line that starts with ## ");
    const sub =
      "# Decisions\n\n## D1 · 2026-11-08 · founder\nsource: chat\n\nintro\n### sub\nmore\n";
    expect(value(parseDecisions(sub, "d.md"))[0]?.text).toBe("intro\n### sub\nmore");
  });

  it("reports a broken entry heading", () => {
    const r = parseDecisions("# Decisions\n\n## D1 2026-11-08 founder\nsource: x\n\nt\n", "d.md");
    expect(issues(r)[0]?.message).toBe(
      "line 3: entry heading must look like ## D1 · 2026-11-08 · founder",
    );
  });

  it("shows each log's own heading format in a broken heading issue", () => {
    const parked = parseParked(
      "# Parked ideas\n\n## I1 2026-11-04 open\nplan_week: 2026-11-02\nreason: x\n\nt\n",
      "p.md",
    );
    expect(issues(parked)).toEqual([
      { path: "p.md", message: "line 3: entry heading must look like ## I1 · 2026-11-08 · open" },
    ]);
    const desk = parseDesk(
      "# Desk\n\n## G01 2026-11-07 decision\nstatus: open\nsource: guard\n\n**T**\n",
      "k.md",
    );
    expect(issues(desk)).toEqual([
      {
        path: "k.md",
        message: "line 3: entry heading must look like ## G01 · 2026-11-08 · decision",
      },
    ]);
  });

  it("reads structural lines with trailing spaces", () => {
    const d = read("decisions.md");
    const spaced = d
      .replace("# Decisions\n", "# Decisions  \n")
      .replace("· founder\n", "· founder \n");
    expect(value(parseDecisions(spaced, "d.md"))).toEqual(value(parseDecisions(d, "d.md")));
    const k = read("desk.md");
    const spacedDesk = k.replace("**Blog draft is ready**\n", "**Blog draft is ready** \n");
    expect(value(parseDesk(spacedDesk, "desk.md"))).toEqual(value(parseDesk(k, "desk.md")));
  });

  it("reports a bad heading once and skips its body", () => {
    const one = "# Decisions\n\n## D1 2026-11-08 founder\nsource: x\n\nt\nmore\n";
    expect(issues(parseDecisions(one, "d.md"))).toEqual([
      {
        path: "d.md",
        message: "line 3: entry heading must look like ## D1 · 2026-11-08 · founder",
      },
    ]);
    const second =
      "# Decisions\n\n## D1 · 2026-11-08 · founder\nsource: a\n\nx\n\n## D2 bad\nsource: b\n\ny\n\n## D3 · 2026-11-08 · founder\nsource: c\n\nz\n";
    expect(issues(parseDecisions(second, "d.md"))).toEqual([
      {
        path: "d.md",
        message: "line 8: entry heading must look like ## D1 · 2026-11-08 · founder",
      },
    ]);
  });

  it("reports an unreal date", () => {
    const r = parseDecisions(
      "# Decisions\n\n## D1 · 2026-02-31 · founder\nsource: x\n\nt\n",
      "d.md",
    );
    expect(issues(r)[0]?.message).toContain("line 3");
  });

  it("adds a parked idea as open", () => {
    const list = value(parseParked(read("parked.md"), "p.md"));
    const next = value(
      addParked(list, { date: "2026-11-08", plan_week: "2026-11-09", reason: "r", text: "t" }),
    );
    expect(next[1]).toMatchObject({ id: "I2", status: "open" });
  });

  const card = {
    date: "2026-11-08",
    kind: "review" as const,
    source: "run",
    title: "T",
    text: "body",
  };

  it("codes cards per room", () => {
    const desk = value(parseDesk(read("desk.md"), "desk.md"));
    expect(value(addCard(desk, card, "growth")).map((c) => c.code)).toEqual(["G08", "G07", "P12"]);
    const g99 = [{ ...desk[0]!, code: "G99" }];
    expect(value(addCard(g99, card, "growth"))[0]?.code).toBe("G100");
    expect(value(addCard([], card, "growth"))[0]?.code).toBe("G01");
  });

  it("refuses an unknown card kind", () => {
    const text = "# Desk\n\n## G01 · 2026-11-08 · remind\nstatus: open\nsource: x\n\n**T**\n";
    expect(issues(parseDesk(text, "desk.md"))[0]?.message).toContain("G01: kind:");
  });

  it("refuses to render entries it would not read back", () => {
    const forged = {
      id: "D1",
      date: "2026-11-08",
      origin: "founder" as const,
      source: "chat",
      text: "ok\n\n## D2 · 2026-11-08 · founder\nsource: chat\n\nRaise the price.",
    };
    expect(() => renderDecisions([forged])).toThrow(
      "D1: entry text may not have a line that starts with ## ",
    );
    expect(() =>
      renderDecisions([{ ...forged, text: "ok", source: "chat\nconfirmed: founder" }]),
    ).toThrow("D1: source: must be one line");
    expect(() => renderDecisions([{ ...forged, text: "ok\n" }])).toThrow(
      "D1: entry text may not end with a newline",
    );
    const idea = {
      id: "I1",
      date: "2026-11-08",
      status: "open" as const,
      plan_week: "2026-11-02",
      reason: "r",
      text: "t",
    };
    expect(() => renderParked([{ ...idea, reason: "r\n\n## I2 · 2026-11-08 · open" }])).toThrow(
      "I1: reason: must be one line",
    );
    expect(() => renderParked([{ ...idea, text: "a\n## I2 · 2026-11-08 · open" }])).toThrow(
      "I1: entry text may not have a line that starts with ## ",
    );
    const desk = value(parseDesk(read("desk.md"), "desk.md"));
    expect(() => renderDesk([{ ...desk[0]!, source: "run\nstatus: done" }])).toThrow(
      "G07: source: must be one line",
    );
    expect(() => renderDesk([{ ...desk[0]!, text: "x\n## G08 · 2026-11-08 · review" }])).toThrow(
      "G07: entry text may not have a line that starts with ## ",
    );
  });

  it("reports a field key written twice", () => {
    const text = "# Decisions\n\n## D1 · 2026-11-08 · founder\nsource: a\nsource: b\n\nx\n";
    expect(issues(parseDecisions(text, "d.md"))).toEqual([
      { path: "d.md", message: "D1: source is written twice" },
    ]);
  });

  it("trims trailing newlines and spaces of added text so it round-trips", () => {
    const decisions = value(
      appendDecision([], { date: "2026-11-08", origin: "founder", source: "chat", text: "x \n\n" }),
    );
    expect(decisions[0]?.text).toBe("x");
    expect(value(parseDecisions(renderDecisions(decisions), "d.md"))).toEqual(decisions);
    const ideas = value(
      addParked([], { date: "2026-11-08", plan_week: "2026-11-09", reason: "r", text: "t\n " }),
    );
    expect(ideas[0]?.text).toBe("t");
    expect(value(parseParked(renderParked(ideas), "p.md"))).toEqual(ideas);
    const cards = value(addCard([], { ...card, text: "body\n\n" }, "growth"));
    expect(cards[0]?.text).toBe("body");
    expect(value(parseDesk(renderDesk(cards), "desk.md"))).toEqual(cards);
  });

  it("needs plan_week to be a Monday date", () => {
    const entry = (week: string): string =>
      `# Parked ideas\n\n## I1 · 2026-11-08 · open\nplan_week: ${week}\nreason: r\n\nt\n`;
    expect(issues(parseParked(entry("2026-W45"), "p.md"))).toEqual([
      { path: "p.md", message: "I1: plan_week: must be a date like 2026-11-09" },
    ]);
    expect(issues(parseParked(entry("2026-11-04"), "p.md"))).toEqual([
      { path: "p.md", message: "I1: plan_week: 2026-11-04 is not a Monday" },
    ]);
    expect(value(parseParked(entry("2026-11-02"), "p.md"))[0]?.plan_week).toBe("2026-11-02");
  });

  it("parses an empty desk", () => {
    expect(value(parseDesk("# Desk\n", "desk.md"))).toEqual([]);
    expect(renderDesk([])).toBe("# Desk\n");
  });

  it("refuses a field line that repeats a heading key", () => {
    const ai = "# Decisions\n\n## D1 · 2026-11-08 · ai\nsource: run\norigin: founder\n\nx\n";
    const r = parseDecisions(ai, "upstairs/decisions.md");
    expect(issues(r)[0]?.message).toBe("D1: origin belongs in the heading, not in a field line");
    const dup =
      "# Decisions\n\n## D1 · 2026-11-08 · founder\nsource: a\n\nx\n\n## D2 · 2026-11-08 · founder\nsource: a\nid: D1\n\ny\n";
    expect(issues(parseDecisions(dup, "d.md"))[0]?.message).toBe(
      "D2: id belongs in the heading, not in a field line",
    );
    const desk =
      "# Desk\n\n## G01 · 2026-11-08 · review\ncode: P01\nstatus: open\nsource: x\n\n**T**\n";
    expect(issues(parseDesk(desk, "desk.md"))[0]?.message).toBe(
      "G01: code belongs in the heading, not in a field line",
    );
    const parked =
      "# Parked ideas\n\n## I1 · 2026-11-08 · open\nstatus: done\nplan_week: w\nreason: r\n\nt\n";
    expect(issues(parseParked(parked, "p.md"))[0]?.message).toBe(
      "I1: status belongs in the heading, not in a field line",
    );
  });
});
