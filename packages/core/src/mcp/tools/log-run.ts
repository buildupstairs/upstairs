import { z } from "zod";
import { finishesBlock } from "../../reported.ts";
import { defineTool } from "../frame.ts";
import { fill } from "../messages.ts";
import { runText } from "../text.ts";
import { MESSAGES } from "../texts.ts";
import {
  checkAnswerRoom,
  checkPlanItem,
  findAgent,
  line,
  planId,
  slug,
  text,
  writtenSource,
} from "./shared.ts";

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
 * is the connection's, with the agent before it. With `finishes`, the run's text
 * ends in the report that its open plan item is finished (row 7): the item stays
 * open until the founder confirms it, and an item that is done needs no report.
 */
export const logRun = defineTool({
  name: "log_run",
  readOnly: false,
  input: z
    .object({
      task: line(3, 300),
      status: z.enum(["done", "blocked"]).optional(),
      agent: slug.optional(),
      plan_item: planId.optional(),
      minutes: z.number().int().min(0).max(1440).optional(),
      cost_eur: z.number().min(0).max(1000).optional(),
      output: line(1, 500).optional(),
      // Checked again after cleaning, which can drop characters.
      summary: text(1, 2000).transform(runText).pipe(z.string().min(1)).optional(),
      finishes: z.boolean().optional(),
    })
    .superRefine((sent, ctx) => {
      if (sent.finishes !== true) return;
      // The frame gives a custom message as it is only with params, so the fix is here.
      const refuse = (path: string, message: string): void =>
        ctx.addIssue({
          code: "custom",
          path: [path],
          message,
          params: { fix: fill(MESSAGES.INPUT_FIX, { path, tool: "log_run" }) },
        });
      if (sent.plan_item === undefined) refuse("plan_item", MESSAGES.LOG_RUN_FINISHES_NO_ITEM);
      else if (sent.status === "blocked") refuse("finishes", MESSAGES.LOG_RUN_FINISHES_BLOCKED);
    }),
  needs: ["runs"],
  async run(sent, ctx, state, issues) {
    const agent =
      sent.agent === undefined ? undefined : findAgent(state.agents, sent.agent, issues);
    if (sent.plan_item !== undefined) checkPlanItem(state.plan, sent.plan_item);
    const finished =
      sent.finishes === true
        ? state.plan.items.find((item) => item.id === sent.plan_item && !item.done)
        : undefined;
    const report = finished === undefined ? [] : [finishesBlock(finished.text)];

    const written = [...(sent.summary === undefined ? [] : [sent.summary]), ...report].join("\n\n");
    if (finished !== undefined) {
      checkAnswerRoom("log_run", "summary", sent.summary ?? "", written);
    }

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
        text: written,
      },
    });
    const message =
      finished === undefined
        ? fill(MESSAGES.LOG_RUN_LOGGED, { id })
        : fill(MESSAGES.LOG_RUN_FINISHES, { id, item: finished.id });
    return { id, message };
  },
});
