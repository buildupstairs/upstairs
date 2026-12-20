import type { Room } from "./agent.ts";

// The weekly scorecard of an agent (plan P8a). Pure: dates are `YYYY-MM-DD`
// strings in UTC arithmetic; the caller turns `now` into the company's local date.

export type ScoreStatus = "on_track" | "flat" | "behind";
export type Measure = "metric" | "tasks";

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_DAYS = 7;
/** "Same" as the previous week: within 5 % of it (call 444). */
const BAND = 0.05;

function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/** The Monday of the week that holds `localDate`. */
export function weekStartOf(localDate: string): string {
  const weekday = new Date(`${localDate}T00:00:00Z`).getUTCDay();
  return addDays(localDate, -((weekday + 6) % 7));
}

/** The Mondays of the `count` latest finished weeks before the one holding `today`, oldest first. */
export function finishedWeeks(today: string, count: number): string[] {
  const current = weekStartOf(today);
  return Array.from({ length: count }, (_, i) => addDays(current, -WEEK_DAYS * (count - i)));
}

/** Decision 441, with the 5 % band of call 444. */
export function scoreStatus(input: {
  value: number;
  previous: number | null;
  target: number | null;
}): ScoreStatus {
  const { value, target } = input;
  const previous = input.previous ?? 0;
  const diff = value - previous;
  // The epsilon keeps an exact 5 % step on decimals inside the band.
  const band = BAND * previous + 1e-9;
  if (target !== null && value >= target) return "on_track";
  if (diff > band) return "on_track";
  if (diff >= -band) return "flat";
  return "behind";
}

export type AgentWeekInput = {
  agent: {
    slug: string;
    name: string;
    createdOn: string;
    metric: { source: string; key: string };
  };
  target: number | null;
  weekStart: string;
  metricValue: number | null;
  runs: Array<{
    date: string;
    status: "done" | "blocked";
    planItem: string | null;
    costEur: number | null;
  }>;
  previous: { value: number; measure: Measure; counted: boolean } | null;
};

export type AgentWeek = {
  slug: string;
  name: string;
  weekStart: string;
  counted: boolean;
  value: number;
  measure: Measure;
  previous: number | null;
  target: number | null;
  status: ScoreStatus | null;
  runs: number;
  planItems: number;
  costEur: number | null;
  metric: { source: string; key: string };
};

/** One agent's week. Runs outside Monday to Sunday of `weekStart` do not count. */
export function agentWeek(input: AgentWeekInput): AgentWeek {
  const { agent, target, weekStart } = input;
  const end = addDays(weekStart, WEEK_DAYS - 1);
  const runs = input.runs.filter((run) => run.date >= weekStart && run.date <= end);
  const measure: Measure = input.metricValue === null ? "tasks" : "metric";
  const value = input.metricValue ?? runs.filter((run) => run.status === "done").length;
  const previous =
    input.previous !== null && input.previous.counted && input.previous.measure === measure
      ? input.previous.value
      : null;
  const costs = runs.map((run) => run.costEur).filter((cost): cost is number => cost !== null);
  const counted = agent.createdOn <= weekStart;
  return {
    slug: agent.slug,
    name: agent.name,
    weekStart,
    counted,
    value,
    measure,
    previous,
    target,
    status: counted ? scoreStatus({ value, previous, target }) : null,
    runs: runs.length,
    planItems: new Set(runs.map((run) => run.planItem).filter((item) => item !== null)).size,
    costEur: costs.length === 0 ? null : costs.reduce((sum, cost) => sum + cost, 0),
    metric: agent.metric,
  };
}

/** A week with no data: the tasks measure and no run logged (decision 453). */
function noData(w: AgentWeek): boolean {
  return w.measure === "tasks" && w.runs === 0;
}

/**
 * Decision 442: two counted finished weeks, both not on track, and no replace card since the
 * earlier one began. Decision 453: no card when both weeks have no data.
 */
export function replaceDue(weeks: AgentWeek[], lastReplaceCardDate: string | null): boolean {
  if (weeks.length < 2) return false;
  const [first, second] = weeks.slice(-2);
  if (first === undefined || second === undefined) return false;
  if (addDays(first.weekStart, WEEK_DAYS) !== second.weekStart) return false;
  for (const w of [first, second]) {
    if (!w.counted || w.status === "on_track" || w.status === null) return false;
  }
  // Decision 453: no card only when both weeks have no data.
  if (noData(first) && noData(second)) return false;
  return lastReplaceCardDate === null || lastReplaceCardDate < first.weekStart;
}

const STATUS_WORDS: Record<ScoreStatus, string> = {
  on_track: "on track",
  flat: "flat",
  behind: "behind",
};

/** What a metric key counts, in plain words after its number (call 456). Core's own map, not web copy. */
const METRIC_WORDS: Record<string, string> = {
  merged_prs_7d: "pull requests merged",
  issues_found_7d: "issues found",
  clicks_7d: "search clicks",
  pieces_drafted_7d: "pieces drafted",
  pieces_published_7d: "pieces drafted",
  tickets_answered_7d: "customer questions answered",
  posts_drafted_7d: "posts drafted",
  posts_published_7d: "posts drafted",
  interviews_summarised_7d: "conversations summarised",
  tasks_done_7d: "tasks done",
};

/** A metric key as plain words: underscores become spaces, a trailing "_<n>d" reads "in <n> days". Web's rule, core's own copy. */
function humaniseKey(key: string): string {
  return key.replace(/_(\d+)d$/, " in $1 days").replace(/_/g, " ");
}

/** The value of a week with its measure: "3 tasks done", "1000 search clicks", or "12 on github". */
function measured(w: AgentWeek): string {
  if (w.measure === "tasks") return `${w.value} tasks done`;
  const words = Object.hasOwn(METRIC_WORDS, w.metric.key) ? METRIC_WORDS[w.metric.key] : undefined;
  return words === undefined
    ? `${w.value} (${humaniseKey(w.metric.key)}, from ${w.metric.source})`
    : `${w.value} ${words}`;
}

function weekLine(w: AgentWeek): string {
  const target = w.target === null ? "no target" : `target ${w.target}`;
  const status = w.status === null ? "not counted" : STATUS_WORDS[w.status];
  return `- Week of ${w.weekStart}: ${measured(w)}, ${target}, ${status}.`;
}

const TITLE_MAX = 1000;

/** The card that suggests replacing an agent. The Head of Brand and Copy scores the text. */
export function replaceCard(input: {
  agent: { slug: string; name: string; room: Room };
  weeks: [AgentWeek, AgentWeek];
  date: string;
}): {
  kind: "replace";
  date: string;
  agent: string;
  source: "scorecard";
  title: string;
  text: string;
} {
  const { weeks, date } = input;
  // The text goes into a Markdown card: no bold marks from the name, and a bounded title.
  const agent = { ...input.agent, name: input.agent.name.replaceAll("**", "") };
  return {
    kind: "replace",
    date,
    agent: agent.slug,
    source: "scorecard",
    title: Array.from(`${agent.name} has not moved its number for two weeks`)
      .slice(0, TITLE_MAX)
      .join(""),
    text: [
      `${agent.name} (${agent.room} room) was not on track in its last two finished weeks.`,
      ...weeks.map(weekLine),
      `To change it, edit its goal or skills in \`upstairs/agents/${agent.slug}.md\`. To remove it, run \`npx upstairs team remove ${agent.slug}\`.`,
    ].join("\n"),
  };
}
