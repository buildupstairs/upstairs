// The Office read model (X1b): pure derivation of each agent's state and last outcome from
// facts the web app's reader collects. No copy here, only codes.
import {
  outcomeOfRun,
  outcomeOfSkip,
  type OutcomeCode,
  type RunStatus,
  type SkipReason,
} from "./outcomes.ts";
import { nextSlot, parseSchedule } from "./schedule.ts";

export type AgentState =
  | "working"
  | "failed"
  | "stopped"
  | "paused"
  | "waits"
  | "own_tool"
  | "worked_today"
  | "not_scheduled"
  | "idle";

export type OfficeFacts = {
  companyId: string;
  timezone: string;
  now: Date;
  version: number;
  agents: {
    id: string;
    slug: string;
    name: string;
    role: string;
    room: string;
    budgetMonthlyEur: number;
    schedule: string | null;
  }[];
  cloudRuns: {
    agentId: string | null;
    agentSlug: string;
    status: RunStatus;
    reason: string | null;
    startedAt: string;
    finishedAt: string | null;
    cardCode: string | null;
  }[];
  skips: { agentId: string; reason: SkipReason; at: string }[];
  openCards: { code: string; room: string }[];
  reportsToday: { agent: string | null; createdAt: string }[];
  plan: {
    weekStart: string;
    items: { itemId: string; text: string; agent: string | null; done: boolean }[];
  } | null;
  pausedSlugs: string[];
  reviewWaiting: { slug: string; cardCode: string }[];
  weekStarts: { weekStart: string; at: string }[];
};

export type OfficeAgent = {
  slug: string;
  name: string;
  role: string;
  room: string;
  state: AgentState;
  stateAt: string | null;
  outcome: {
    code: OutcomeCode;
    at: string;
    cardCode: string | null;
    room: string | null;
    openCount: number | null;
    /** True while the outcome still describes the agent: its cause holds, or a run is from today. */
    current: boolean;
  } | null;
  nextRun: string | null;
  planItems: { itemId: string; text: string }[];
};

export type OfficeModel = {
  version: number;
  asOf: string;
  openCards: number;
  openByRoom: Record<string, number>;
  agents: OfficeAgent[];
  plan: {
    weekStart: string;
    items: { itemId: string; text: string; agent: string | null; done: boolean }[];
  } | null;
  recent: {
    drafts: { code: string; at: string }[];
    outcomes: { slug: string; code: OutcomeCode; at: string }[];
    weekStarts: { weekStart: string; at: string }[];
  };
};

const WEEK_MS = 7 * 24 * 3_600_000;
const ms = (iso: string): number => new Date(iso).getTime();

function stateOfOutcome(code: OutcomeCode): AgentState | null {
  if (code === "done") return null;
  if (code === "not_open") return "idle";
  if (code === "could_not_start" || code.startsWith("failed_")) return "failed";
  if (code.startsWith("stopped_")) return "stopped";
  if (code.startsWith("paused_")) return "paused";
  return "waits";
}

function nextRunOf(schedule: string | null, timezone: string, now: Date): string | null {
  if (schedule === null) return null;
  const parsed = parseSchedule(schedule);
  if (parsed === null) return null;
  try {
    return nextSlot(parsed, timezone, now, { afterTick: true })?.toISOString() ?? null;
  } catch {
    return null;
  }
}

export function buildOffice(facts: OfficeFacts): OfficeModel {
  const { now, timezone } = facts;
  let dayOf: (at: Date) => string;
  try {
    const f = new Intl.DateTimeFormat("en-CA", { timeZone: timezone });
    dayOf = (at) => f.format(at);
  } catch {
    dayOf = (at) => at.toISOString().slice(0, 10);
  }
  const today = dayOf(now);
  const since = now.getTime() - WEEK_MS;

  const openByRoom: Record<string, number> = {};
  for (const c of facts.openCards) openByRoom[c.room] = (openByRoom[c.room] ?? 0) + 1;

  // A present-tense outcome ("waits", "paused") is the agent's state only while its cause holds;
  // otherwise the agent falls through to the next rule and the outcome stays as history.
  const holds = (slug: string, code: OutcomeCode, at: string): boolean => {
    const day = dayOf(new Date(at));
    switch (code) {
      case "waits_review":
        return facts.reviewWaiting.some((w) => w.slug === slug);
      case "waits_tomorrow":
      case "waits_room":
        return day === today;
      case "waits_month":
        return day.slice(0, 7) === today.slice(0, 7);
      case "paused_cap":
      case "paused_credit":
        return facts.pausedSlugs.includes(slug) || day === today;
      default:
        return true;
    }
  };

  const slugOfId = new Map(facts.agents.map((a) => [a.id, a.slug]));
  type Event = { code: OutcomeCode; at: string; cardCode: string | null; fromSkip: boolean };
  const eventsOf = (slug: string, id: string): Event[] => {
    const out: Event[] = [];
    for (const r of facts.cloudRuns) {
      if (r.agentId !== id && !(r.agentId === null && r.agentSlug === slug)) continue;
      const code = outcomeOfRun(r);
      if (code === null) continue;
      out.push({ code, at: r.finishedAt ?? r.startedAt, cardCode: r.cardCode, fromSkip: false });
    }
    for (const s of facts.skips) {
      if (s.agentId === id) {
        out.push({ code: outcomeOfSkip(s.reason), at: s.at, cardCode: null, fromSkip: true });
      }
    }
    return out;
  };

  const agents: OfficeAgent[] = facts.agents.map((a) => {
    const planItems = (facts.plan?.items ?? [])
      .filter((i) => i.agent === a.slug)
      .map((i) => ({ itemId: i.itemId, text: i.text }));
    const nextRun = nextRunOf(a.schedule, timezone, now);
    const base = { slug: a.slug, name: a.name, role: a.role, room: a.room, nextRun, planItems };

    // The latest event; a skip must be strictly newer than a run to win.
    let last: Event | null = null;
    for (const e of eventsOf(a.slug, a.id)) {
      if (last === null || ms(e.at) > ms(last.at) || (ms(e.at) === ms(last.at) && last.fromSkip)) {
        last = e;
      }
    }
    const outcome: OfficeAgent["outcome"] =
      last === null
        ? null
        : {
            code: last.code,
            at: last.at,
            cardCode:
              last.code === "done"
                ? last.cardCode
                : last.code === "waits_review"
                  ? (facts.reviewWaiting.find((w) => w.slug === a.slug)?.cardCode ?? null)
                  : null,
            room: last.code === "waits_room" ? a.room : null,
            openCount: last.code === "waits_room" ? (openByRoom[a.room] ?? 0) : null,
            current:
              last.code === "done"
                ? dayOf(new Date(last.at)) === today
                : holds(a.slug, last.code, last.at),
          };
    const done = (state: AgentState, stateAt: string | null): OfficeAgent => ({
      ...base,
      state,
      stateAt,
      outcome,
    });

    const running = facts.cloudRuns.find(
      (r) =>
        r.status === "running" &&
        (r.agentId === a.id || (r.agentId === null && r.agentSlug === a.slug)),
    );
    if (running) return done("working", running.startedAt);

    if (outcome && holds(a.slug, outcome.code, outcome.at)) {
      const s = stateOfOutcome(outcome.code);
      if (s !== null) return done(s, outcome.at);
    }
    if (facts.pausedSlugs.includes(a.slug)) return done("paused", null);
    if (a.budgetMonthlyEur === 0) return done("own_tool", null);

    const finished = facts.cloudRuns.find(
      (r) =>
        r.status === "done" &&
        r.finishedAt !== null &&
        (r.agentId === a.id || (r.agentId === null && r.agentSlug === a.slug)) &&
        dayOf(new Date(r.finishedAt)) === today,
    );
    if (finished?.finishedAt) return done("worked_today", finished.finishedAt);
    const report = facts.reportsToday.find(
      (r) => r.agent === a.slug && dayOf(new Date(r.createdAt)) === today,
    );
    if (report) return done("worked_today", report.createdAt);

    if (a.schedule === null) return done("not_scheduled", null);
    return done("idle", null);
  });

  const byNewest = <T extends { at: string }>(xs: T[]): T[] =>
    xs.sort((x, y) => ms(y.at) - ms(x.at));
  const recentNow = (iso: string): boolean => ms(iso) >= since;

  const drafts: { code: string; at: string }[] = [];
  const outcomes: { slug: string; code: OutcomeCode; at: string }[] = [];
  for (const r of facts.cloudRuns) {
    const code = outcomeOfRun(r);
    const at = r.finishedAt ?? r.startedAt;
    if (code === null || !recentNow(at)) continue;
    if (code === "done") {
      if (r.cardCode !== null) drafts.push({ code: r.cardCode, at });
    } else {
      outcomes.push({ slug: r.agentSlug, code, at });
    }
  }
  for (const s of facts.skips) {
    const slug = slugOfId.get(s.agentId);
    if (slug !== undefined && recentNow(s.at)) {
      outcomes.push({ slug, code: outcomeOfSkip(s.reason), at: s.at });
    }
  }

  return {
    version: facts.version,
    asOf: now.toISOString(),
    openCards: facts.openCards.length,
    openByRoom,
    agents,
    plan: facts.plan,
    recent: {
      drafts: byNewest(drafts),
      outcomes: byNewest(outcomes),
      weekStarts: byNewest(facts.weekStarts.filter((w) => recentNow(w.at))),
    },
  };
}
