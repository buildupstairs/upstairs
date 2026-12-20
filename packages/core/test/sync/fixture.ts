import type { SyncedState } from "../../src/sync/records.ts";

/**
 * A small synced company: the base of most merge tests. Each test copies it
 * with `clone` and changes one side.
 */
export function baseState(): SyncedState {
  return {
    company: {
      name: "Lumen",
      offer: "Bookkeeping for small studios",
      audience: "Design studios with 2 to 10 people",
      stage: 3,
      numbers: { mrr_eur: 1200 },
      voice: "Plain, warm",
      constraints: { monthly_budget_eur: 200 },
      tools: ["github"],
      notes: "Lumen sells to studios.\n",
    },
    plan: {
      week_start: "2026-11-16",
      small_minutes: 30,
      quarter_goal: "25 paying customers",
      items: [
        { id: "P1", text: "Publish three articles", agent: "juno", done: false },
        { id: "P2", text: "Call five trial users", done: true },
        { id: "P3", text: "Fix the signup form", done: false },
        { id: "P4", text: "Write the pricing page", done: false },
      ],
      notes: "Keep the week small.\n",
    },
    agents: [
      {
        slug: "juno",
        role: "growth-seo",
        name: "Juno",
        room: "growth",
        goal: "3 articles live this week",
        metric: { source: "search_console", key: "clicks_7d" },
        budget: { monthly_eur: 10 },
        schedule: "weekdays 09:00",
        skills: ["seo-brief", "writing-rules"],
        connections: ["search_console"],
        job: "Write briefs and drafts.\n",
      },
    ],
    memory: [
      {
        slug: "customers",
        title: "Customers",
        updated: "2026-11-08",
        facts: "- Fourteen studios pay today.\n",
      },
    ],
    decisions: [1, 2, 3, 4, 5, 6].map((n) => ({
      id: `D${n}`,
      date: "2026-11-02",
      origin: "founder" as const,
      source: "interview",
      text: `Decision ${n}.`,
    })),
    parked: [
      {
        id: "I1",
        date: "2026-11-04",
        status: "open",
        agent: "juno",
        plan_week: "2026-11-16",
        reason: "not on this week's plan",
        text: "A rate calculator.",
      },
    ],
    desk: [
      {
        code: "G07",
        date: "2026-11-07",
        kind: "review",
        status: "open",
        agent: "juno",
        plan_item: "P1",
        source: "run 2026-11-07",
        title: "Blog draft is ready",
        text: "The draft is ready for your read.",
      },
      {
        code: "P12",
        date: "2026-11-06",
        kind: "decision",
        status: "open",
        source: "guard",
        title: "Pick the first integration",
        text: "Search console or the repo first?",
      },
    ],
    runs: [
      {
        id: "A1",
        date: "2026-11-07",
        status: "done",
        agent: "juno",
        plan_item: "P1",
        source: "claude-code",
        task: "Draft the pricing article",
        text: "Drafted the article.",
      },
    ],
  };
}

export function clone<T>(value: T): T {
  return structuredClone(value);
}
