import { z } from "zod";
import { defineTool } from "../frame.ts";
import { fill } from "../messages.ts";
import { blockText } from "../text.ts";
import { MESSAGES } from "../texts.ts";
import { checkPlanItem, findAgent, line, planId, slug, text, writtenSource } from "./shared.ts";

/**
 * A cost to the cent. runs.md writes a cost with two decimals, so log_run
 * rounds before it writes and the run reads back as it was logged: 0.126
 * becomes 0.13, 0.123 becomes 0.12. A half cent rounds up as the number holds
 * it: 0.125 is exact and becomes 0.13, while 0.145 is a little less than that
 * as a number and becomes 0.14.
 */
function toCents(eur: number): number {
  return Math.round(eur * 100) / 100;
}

/**
 * Logs one run in runs.md: the work of an agent or a conversation with the
 * founder's assistant, with its task and, when the call gives them, the agent,
 * the plan item, the minutes, the cost, the output and a summary. The source
 * is the connection's, with the agent before it.
 */
export const logRun = defineTool({
  name: "log_run",
  readOnly: false,
  input: z.object({
    task: line(3, 300),
    status: z.enum(["done", "blocked"]).optional(),
    agent: slug.optional(),
    plan_item: planId.optional(),
    minutes: z.number().int().min(0).max(1440).optional(),
    cost_eur: z.number().min(0).max(1000).optional(),
    output: line(1, 500).optional(),
    // Checked again after cleaning, which can drop characters.
    summary: text(1, 2000).transform(blockText).pipe(z.string().min(1)).optional(),
  }),
  needs: ["runs"],
  async run(sent, ctx, state, issues) {
    const agent =
      sent.agent === undefined ? undefined : findAgent(state.agents, sent.agent, issues);
    if (sent.plan_item !== undefined) checkPlanItem(state.plan, sent.plan_item);

    const id = await ctx.store.apply({
      kind: "run",
      run: {
        date: ctx.today(),
        status: sent.status ?? "done",
        ...(agent === undefined ? {} : { agent: agent.slug }),
        ...(sent.plan_item === undefined ? {} : { plan_item: sent.plan_item }),
        ...(sent.minutes === undefined ? {} : { minutes: sent.minutes }),
        ...(sent.cost_eur === undefined ? {} : { cost_eur: toCents(sent.cost_eur) }),
        ...(sent.output === undefined ? {} : { output: sent.output }),
        source: writtenSource(ctx.source(), agent === undefined ? {} : { agent: agent.slug }),
        task: sent.task,
        text: sent.summary ?? "",
      },
    });
    return { id, message: fill(MESSAGES.LOG_RUN_LOGGED, { id }) };
  },
});
