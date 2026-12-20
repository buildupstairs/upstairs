import { z } from "zod";
import { type AgentBriefSections, defineTool, report } from "../frame.ts";
import { fill } from "../messages.ts";
import { MESSAGES } from "../texts.ts";
import { findAgent, line } from "./shared.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

/** The date `days` after a `YYYY-MM-DD` date. */
function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/**
 * One agent's brief: its file, its items on the plan and how many runs it
 * logged in the founder's current week. Where the host builds it (rc Task 11,
 * decision 743 item 6), also `brief`: the brief the agent's run reads, by its
 * sections in the builder's order, with its hash and the sections it cut. The
 * tool's description is unchanged; only its output grows. A brief that fails to
 * build is left out and reported to `onError`: the rest of the answer stands.
 */
export const getAgentBrief = defineTool({
  name: "get_agent_brief",
  readOnly: true,
  input: z.object({ agent: line(1, 60) }),
  needs: ["runs"],
  async run(input, ctx, state, issues) {
    const agent = findAgent(state.agents, input.agent, issues);
    const weekStart = ctx.thisWeek();
    const weekEnd = addDays(weekStart, 7);
    let brief: AgentBriefSections | null = null;
    if (ctx.brief !== undefined) {
      try {
        brief = await ctx.brief({ state, agent: agent.slug, today: ctx.today() });
      } catch (error) {
        report(
          ctx,
          "get_agent_brief",
          error,
          "[upstairs] get_agent_brief: could not build the brief:",
        );
      }
    }

    return {
      agent: {
        slug: agent.slug,
        name: agent.name,
        role: agent.role,
        room: agent.room,
        job: agent.job.trim(),
        goal: agent.goal,
        metric: { source: agent.metric.source, key: agent.metric.key },
        budget_eur_month: agent.budget.monthly_eur,
        ...(agent.schedule === undefined ? {} : { schedule: agent.schedule }),
        skills: agent.skills,
        connections: agent.connections,
      },
      plan_items: state.plan.items
        .filter((item) => item.agent === agent.slug)
        .map(({ id, text, done }) => ({ id, text, done })),
      runs_this_week: state.runs.filter(
        (run) => run.agent === agent.slug && run.date >= weekStart && run.date < weekEnd,
      ).length,
      ...(brief === null ? {} : { brief }),
      message: fill(MESSAGES.GET_AGENT_BRIEF_OK, { name: agent.name }),
    };
  },
});
