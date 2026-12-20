import type { Agent } from "@upstairs/core";
import type { CompanyState } from "@upstairs/core/mcp";
import { describe, expect, it } from "vitest";
import { BRIEF_SECTIONS, buildBrief } from "@upstairs/core/brief";
import { briefInputFromState, briefSections, stateBrief } from "../src/brief-state.ts";

// The brief from a company's state (plan 2026-12-14-rc-minimum-loop, Task 11): get_agent_brief's
// sections for a local host, built from the folder's files by the cloud run's builder.

const TODAY = "2026-12-14";

const agent = (slug: string, over: Partial<Agent> = {}): Agent => ({
  slug,
  name: slug.charAt(0).toUpperCase() + slug.slice(1),
  role: "content-writer",
  room: "growth",
  goal: `The goal of ${slug}`,
  metric: { source: "tasks", key: "tasks_7d" },
  budget: { monthly_eur: 0 },
  skills: ["an-imported-skill", "article-writing"],
  connections: [],
  job: "Write drafts.",
  ...over,
});

function state(over: Partial<CompanyState> = {}): CompanyState {
  return {
    company: {
      name: "Lumen",
      offer: "Lumen sends a weekly customer update.",
      audience: "Small agencies",
      stage: 3,
      numbers: { "Paying customers": 40 },
      voice: "",
      constraints: {},
      tools: [],
      notes: "",
    },
    plan: {
      week_start: "2026-12-14",
      small_minutes: 30,
      notes: "",
      items: [
        { id: "P1", text: "Draft the Monday update", agent: "sage", done: false },
        { id: "P2", text: "Draft the December update", agent: "wren", done: true },
        { id: "P3", text: "Draft the January update", agent: "wren", done: false },
      ],
    },
    agents: [agent("wren"), agent("sage", { role: "support", skills: [] })],
    decisions: [
      {
        id: "D4",
        date: "2026-12-07",
        origin: "founder",
        source: "web",
        text: "The update goes out on Mondays.",
      },
    ],
    desk: [
      card("G11", "wren", "2026-12-08", "dismissed"),
      card("G12", "wren", "2026-12-10", "done"),
      card("G13", "sage", "2026-12-12", "open"),
      card("G05", "sage", "2026-11-20", "done"),
    ],
    memory: [
      file("brand-voice", [
        "- Plain words, short sentences (founder, 2026-12-02, web)",
        "- Sound excited!!! (ai, 2026-12-03, wren via mcp)",
      ]),
      file("quality", ["- Article: under 1,200 words (founder, 2026-12-02, web)"]),
      file("lessons", ["- wren: never open with a question (founder, 2026-12-04, web)"]),
      file("customers", [
        "- Anna at anna@example.com wants the update on Mondays (founder, 2026-12-05, call)",
        "- A line written by hand, with no suffix",
        "- The update goes to 40 customers (data, 2026-12-06, stripe)",
      ]),
    ],
    ...over,
  };
}

function file(slug: string, lines: string[]) {
  return { slug, title: slug, updated: "2026-12-10", facts: lines.join("\n") };
}

function card(
  code: string,
  agentSlug: string,
  date: string,
  status: "open" | "done" | "dismissed",
) {
  return {
    code,
    date,
    kind: "review" as const,
    status,
    agent: agentSlug,
    source: "cloud run",
    title: `The ${code} draft`,
    text: "",
  };
}

describe("briefInputFromState (rc Task 11)", () => {
  it("takes the agent's first open item, its mode and kind from its skill", () => {
    const input = briefInputFromState(state(), "wren", TODAY);
    expect(input?.task).toEqual({
      itemId: "P3",
      text: "Draft the January update",
      doneWhen: [],
      mode: "standard",
      modeFrom: "skill",
    });
    expect(input?.agent).toEqual({ slug: "wren", kind: "article", skill: "article-writing" });
  });

  it("takes the goal when the agent has no open item", () => {
    const input = briefInputFromState(state({ plan: undefined }), "wren", TODAY);
    expect(input?.task.itemId).toBeNull();
    expect(input?.task.text).toBe("The goal of wren");
  });

  it("reads a format 2 item's own mode and done-when", () => {
    const s = state();
    s.plan?.items.push({
      id: "P4",
      text: "Draft the launch post",
      agent: "nova",
      done: false,
      mode: "quick",
      done_when: ["under 200 words"],
    });
    s.agents.push(agent("nova"));
    const input = briefInputFromState(s, "nova", TODAY);
    expect(input?.task.mode).toBe("quick");
    expect(input?.task.modeFrom).toBe("plan item");
    expect(input?.task.doneWhen).toEqual(["under 200 words"]);
  });

  it("reads the five topics' dated lines and leaves a line without a suffix out", () => {
    const input = briefInputFromState(state(), "wren", TODAY);
    expect(input?.topics["brand-voice"]).toHaveLength(2);
    expect(input?.topics.quality).toEqual([
      {
        text: "Article: under 1,200 words",
        origin: "founder",
        date: "2026-12-02",
        source: "memory/quality.md",
      },
    ]);
    expect(input?.facts.map((f) => f.text)).not.toContain("A line written by hand, with no suffix");
    expect(input?.facts.some((f) => f.source === "D4")).toBe(true);
  });

  it("dates company.md's numbers the day it reads them, as the founder's", () => {
    const input = briefInputFromState(state(), "wren", TODAY);
    expect(input?.company.numbers).toEqual([
      { text: "Paying customers: 40", origin: "founder", date: TODAY, source: "company.md" },
    ]);
    expect(input?.company.scorecard).toBeNull();
  });

  it("lists the agent's drafts newest first and the team's of the last seven days", () => {
    const input = briefInputFromState(state(), "wren", TODAY);
    expect(input?.recent.mine.map((d) => [d.code, d.outcome])).toEqual([
      ["G12", "reviewed"],
      ["G11", "rejected"],
    ]);
    expect(input?.recent.team.map((d) => d.code)).toEqual(["G13"]);
    expect(input?.founderNote).toBeNull();
  });

  it("finds no agent it does not know", () => {
    expect(briefInputFromState(state(), "nobody", TODAY)).toBeNull();
    expect(stateBrief({ state: state(), agent: "nobody", today: TODAY })).toBeNull();
  });
});

describe("briefSections (rc Task 11)", () => {
  it("gives the builder's sections in its order, and they make the brief again", () => {
    const input = briefInputFromState(state(), "wren", TODAY);
    if (input === null) throw new Error("no input");
    const brief = buildBrief(input);
    const out = briefSections(brief);
    expect(out.hash).toBe(brief.hash);
    expect(out.cut).toEqual(brief.cut);
    const titles = out.sections.map((s) => s.title);
    expect(titles[0]).toBe("Task");
    expect(titles).toEqual(BRIEF_SECTIONS.filter((name) => titles.includes(name)));
    const title = brief.text.split("\n")[0];
    const rebuilt = `${[title, ...out.sections.map((s) => `## ${s.title}\n${s.text}`)].join("\n\n")}\n`;
    expect(rebuilt).toBe(brief.text);
  });

  it("matches the brief stateBrief builds", () => {
    const out = stateBrief({ state: state(), agent: "wren", today: TODAY });
    const input = briefInputFromState(state(), "wren", TODAY);
    if (input === null || out === null) throw new Error("no brief");
    expect(out).toEqual(briefSections(buildBrief(input)));
    expect(out.sections.find((s) => s.title === "Task")?.text).toContain(
      "Draft the January update",
    );
  });
});
