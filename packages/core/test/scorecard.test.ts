import { describe, expect, it } from "vitest";
import {
  agentWeek,
  finishedWeeks,
  replaceCard,
  replaceDue,
  scoreStatus,
  weekStartOf,
  type AgentWeek,
  type AgentWeekInput,
} from "../src/scorecard.ts";

const agent = {
  slug: "outreach",
  name: "Outreach",
  createdOn: "2026-10-01",
  metric: { source: "manual", key: "replies" },
};

function input(over: Partial<AgentWeekInput> = {}): AgentWeekInput {
  return {
    agent,
    target: null,
    weekStart: "2026-11-09",
    metricValue: null,
    runs: [],
    previous: null,
    ...over,
  };
}

function week(over: Partial<AgentWeek> = {}): AgentWeek {
  return {
    slug: "outreach",
    name: "Outreach",
    weekStart: "2026-11-02",
    counted: true,
    value: 1,
    measure: "metric",
    previous: null,
    target: 3,
    status: "behind",
    runs: 0,
    planItems: 0,
    costEur: null,
    metric: agent.metric,
    ...over,
  };
}

describe("scoreStatus", () => {
  it("with a target of 3", () => {
    expect(scoreStatus({ value: 3, previous: 0, target: 3 })).toBe("on_track");
    expect(scoreStatus({ value: 2, previous: 2, target: 3 })).toBe("flat");
    expect(scoreStatus({ value: 1, previous: 2, target: 3 })).toBe("behind");
    expect(scoreStatus({ value: 2, previous: 1, target: 3 })).toBe("on_track");
    expect(scoreStatus({ value: 0, previous: null, target: 3 })).toBe("flat");
  });
  it("without a target, with a 5 % band", () => {
    expect(scoreStatus({ value: 1050, previous: 1000, target: null })).toBe("flat");
    expect(scoreStatus({ value: 1060, previous: 1000, target: null })).toBe("on_track");
    expect(scoreStatus({ value: 940, previous: 1000, target: null })).toBe("behind");
    expect(scoreStatus({ value: 0, previous: 0, target: null })).toBe("flat");
  });
  it("holds the band at its edge on decimals", () => {
    expect(scoreStatus({ value: 1.05, previous: 1, target: null })).toBe("flat");
    expect(scoreStatus({ value: 0.95, previous: 1, target: null })).toBe("flat");
    expect(scoreStatus({ value: 11.55, previous: 11, target: null })).toBe("flat");
    expect(scoreStatus({ value: 1.06, previous: 1, target: null })).toBe("on_track");
    expect(scoreStatus({ value: 0.94, previous: 1, target: null })).toBe("behind");
  });
  it("lets a met target win over a fall", () => {
    expect(scoreStatus({ value: 3, previous: 10, target: 3 })).toBe("on_track");
  });
});

describe("weeks", () => {
  it("finds the Monday", () => {
    expect(weekStartOf("2026-11-22")).toBe("2026-11-16");
    expect(weekStartOf("2026-11-23")).toBe("2026-11-23");
  });
  it("crosses the year", () => {
    expect(weekStartOf("2027-01-01")).toBe("2026-12-28");
    expect(finishedWeeks("2027-01-04", 2)).toEqual(["2026-12-21", "2026-12-28"]);
  });
  it("lists the finished weeks, oldest first", () => {
    expect(finishedWeeks("2026-11-22", 2)).toEqual(["2026-11-02", "2026-11-09"]);
  });
});

describe("agentWeek", () => {
  it("lets the metric value win over tasks", () => {
    const w = agentWeek(
      input({
        metricValue: 7,
        runs: [{ date: "2026-11-10", status: "done", planItem: null, costEur: null }],
      }),
    );
    expect(w.value).toBe(7);
    expect(w.measure).toBe("metric");
    expect(w.metric).toEqual(agent.metric);
  });
  it("counts done runs when there is no metric value", () => {
    const w = agentWeek(
      input({
        runs: [
          { date: "2026-11-10", status: "done", planItem: "a", costEur: 0.5 },
          { date: "2026-11-11", status: "done", planItem: "a", costEur: 0.25 },
          { date: "2026-11-12", status: "blocked", planItem: "b", costEur: null },
          { date: "2026-11-16", status: "done", planItem: "c", costEur: 9 },
          { date: "2026-11-08", status: "done", planItem: "d", costEur: 9 },
        ],
      }),
    );
    expect(w.measure).toBe("tasks");
    expect(w.value).toBe(2);
    expect(w.runs).toBe(3);
    expect(w.planItems).toBe(2);
    expect(w.costEur).toBe(0.75);
  });
  it("gives a null cost when every cost is null", () => {
    const w = agentWeek(
      input({ runs: [{ date: "2026-11-10", status: "done", planItem: null, costEur: null }] }),
    );
    expect(w.costEur).toBeNull();
    expect(w.planItems).toBe(0);
  });
  it("does not count a week before the agent existed", () => {
    const w = agentWeek(input({ agent: { ...agent, createdOn: "2026-11-10" } }));
    expect(w.counted).toBe(false);
    expect(w.status).toBeNull();
  });
  it("counts an agent created on the week's Monday", () => {
    expect(agentWeek(input({ agent: { ...agent, createdOn: "2026-11-09" } })).counted).toBe(true);
  });
  it("treats an uncounted previous week as none", () => {
    const w = agentWeek(
      input({
        agent: { ...agent, createdOn: "2026-11-10" },
        weekStart: "2026-11-16",
        metricValue: 4,
        previous: { value: 100, measure: "metric", counted: false },
      }),
    );
    expect(w.previous).toBeNull();
    expect(w.status).toBe("on_track");
  });
  it("scores a change of measure as if the previous week were 0", () => {
    const w = agentWeek(
      input({ metricValue: 5, previous: { value: 100, measure: "tasks", counted: true } }),
    );
    expect(w.status).toBe("on_track");
    const z = agentWeek(
      input({ metricValue: 0, previous: { value: 100, measure: "tasks", counted: true } }),
    );
    expect(z.status).toBe("flat");
  });
  it("ignores a previous week with the other measure", () => {
    const w = agentWeek(
      input({ metricValue: 5, previous: { value: 1, measure: "tasks", counted: true } }),
    );
    expect(w.previous).toBeNull();
    const same = agentWeek(
      input({ metricValue: 5, previous: { value: 1, measure: "metric", counted: true } }),
    );
    expect(same.previous).toBe(1);
    expect(same.status).toBe("on_track");
  });
});

describe("replaceDue", () => {
  const flat = week({ weekStart: "2026-11-02", status: "flat" });
  const behind = week({ weekStart: "2026-11-09", status: "behind" });
  it("is true for flat, then behind", () => {
    expect(replaceDue([flat, behind], null)).toBe(true);
  });
  it("is false when the latest week is on track", () => {
    expect(replaceDue([flat, week({ status: "on_track" })], null)).toBe(false);
  });
  it("is false when a week is not counted", () => {
    expect(replaceDue([week({ counted: false, status: null }), behind], null)).toBe(false);
  });
  it("is false with a card on the earlier Monday, true a day before", () => {
    expect(replaceDue([flat, behind], "2026-11-02")).toBe(false);
    expect(replaceDue([flat, behind], "2026-11-01")).toBe(true);
  });
  it("is false when the weeks are not consecutive", () => {
    expect(replaceDue([flat, week({ weekStart: "2026-11-16", status: "behind" })], null)).toBe(
      false,
    );
  });
  it("is false with fewer than two weeks", () => {
    expect(replaceDue([behind], null)).toBe(false);
  });
  it("is false when both weeks have no data: the tasks measure and no run", () => {
    const empty = { measure: "tasks" as const, runs: 0, value: 0 };
    expect(replaceDue([week({ ...flat, ...empty }), week({ ...behind, ...empty })], null)).toBe(
      false,
    );
  });
  it("is true when one week is behind and the other has no data", () => {
    const empty = { measure: "tasks" as const, runs: 0, value: 0 };
    expect(replaceDue([week({ ...flat, ...empty }), behind], null)).toBe(true);
    expect(replaceDue([flat, week({ ...behind, ...empty })], null)).toBe(true);
  });
  it("is true for tasks weeks with runs, and for a metric week with no run", () => {
    const tasks = { measure: "tasks" as const, runs: 2, value: 1 };
    expect(replaceDue([week({ ...flat, ...tasks }), week({ ...behind, ...tasks })], null)).toBe(
      true,
    );
    expect(replaceDue([week({ ...flat, runs: 0 }), week({ ...behind, runs: 0 })], null)).toBe(true);
  });
});

describe("replaceCard", () => {
  const outreach = { slug: "outreach", name: "Outreach", room: "growth" as const };
  const weeks: [AgentWeek, AgentWeek] = [
    week({ weekStart: "2026-11-02", value: 2, target: 3, status: "flat" }),
    week({ weekStart: "2026-11-09", value: 1, target: 3, status: "behind" }),
  ];

  it("names both weeks with their measure, and what the founder can do", () => {
    const card = replaceCard({ agent: outreach, weeks, date: "2026-11-16" });
    expect(card.kind).toBe("replace");
    expect(card.source).toBe("scorecard");
    expect(card.agent).toBe("outreach");
    expect(card.text).toBe(
      [
        "Outreach (growth room) was not on track in its last two finished weeks.",
        "- Week of 2026-11-02: 2 (replies, from manual), target 3, flat.",
        "- Week of 2026-11-09: 1 (replies, from manual), target 3, behind.",
        "To change it, edit its goal or skills in `upstairs/agents/outreach.md`. To remove it, run `npx upstairs team remove outreach`.",
      ].join("\n"),
    );
    expect(card.text).not.toContain("team propose");
    expect(card.text).not.toContain("team accept");
    for (const s of [card.title, card.text]) {
      expect(s).not.toContain("\u2014");
      expect(s).not.toContain("!");
    }
  });

  it("names a tasks week and a known metric by their measure", () => {
    const card = replaceCard({
      agent: outreach,
      weeks: [
        week({ measure: "tasks", value: 0, runs: 1, status: "flat", target: 3 }),
        week({
          weekStart: "2026-11-09",
          value: 1000,
          metric: { source: "search_console", key: "clicks_7d" },
          status: "behind",
        }),
      ],
      date: "2026-11-16",
    });
    expect(card.text).toContain("- Week of 2026-11-02: 0 tasks done, target 3, flat.");
    expect(card.text).toContain("- Week of 2026-11-09: 1000 search clicks, target 3, behind.");
  });

  it("removes bold marks from the name and caps the title", () => {
    const bold = replaceCard({
      agent: { ...outreach, name: "**Out**reach" },
      weeks,
      date: "2026-11-16",
    });
    expect(bold.title).toBe("Outreach has not moved its number for two weeks");
    expect(bold.text.startsWith("Outreach (growth room)")).toBe(true);
    const long = replaceCard({
      agent: { ...outreach, name: "N".repeat(5000) },
      weeks,
      date: "2026-11-16",
    });
    expect(long.title).toHaveLength(1000);
  });

  it("never splits a surrogate pair at the title's cut", () => {
    const card = replaceCard({
      agent: { ...outreach, name: "N".repeat(989) + "\u{1F600}".repeat(20) },
      weeks,
      date: "2026-11-16",
    });
    expect(Array.from(card.title)).toHaveLength(1000);
    expect(card.title).not.toMatch(/[\uD800-\uDBFF]$/);
  });

  it("names an unknown metric key in words, with its source", () => {
    const card = replaceCard({
      agent: outreach,
      weeks: [
        week({
          metric: { source: "manual", key: "something_else_7d" },
          value: 2,
          target: 3,
          status: "flat",
        }),
        weeks[1],
      ],
      date: "2026-11-16",
    });
    expect(card.text).toContain(
      "- Week of 2026-11-02: 2 (something else in 7 days, from manual), target 3, flat.",
    );
  });
});
