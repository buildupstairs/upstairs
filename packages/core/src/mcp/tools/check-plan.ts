import { z } from "zod";
import { guardRubric, preClassify } from "../../guard.ts";
import { findItem, isPlanCurrentFor } from "../../plan-logic.ts";
import { defineTool } from "../frame.ts";
import { fill } from "../messages.ts";
import { lineText } from "../text.ts";
import { MESSAGES } from "../texts.ts";
import { findAgent, planId, slug, text } from "./shared.ts";

/** A plan item's text inside the on_plan sentence: one line, without a closing stop of its own. */
function itemInSentence(text: string): string {
  return lineText(text).replace(/[.!?]+$/, "");
}

/**
 * The focus guard. It answers on_plan when the call names an open plan item
 * (of the same agent, when both name one), small when the founder would need
 * less than the plan's small minutes to do the task by hand, and otherwise
 * needs_judgement with the founder's rubric (decisions 189, 190), which
 * `guardRubric` gives unchanged. It never answers off_plan itself
 * (decision 138): the assistant decides that with the rubric.
 */
export const checkPlan = defineTool({
  name: "check_plan",
  readOnly: true,
  input: z.object({
    task: text(3, 500),
    estimate_minutes: z.number().int().min(0).max(1440).optional(),
    plan_item: planId.optional(),
    agent: slug.optional(),
  }),
  needs: [],
  async run(input, ctx, state, issues) {
    const { plan } = state;
    const agent =
      input.agent === undefined ? undefined : findAgent(state.agents, input.agent, issues);
    const verdict = preClassify(
      {
        text: input.task,
        ...(input.plan_item === undefined ? {} : { plan_item: input.plan_item }),
        ...(agent === undefined ? {} : { agent: agent.slug }),
        ...(input.estimate_minutes === undefined
          ? {}
          : { estimate_minutes: input.estimate_minutes }),
      },
      plan,
    );
    const current = isPlanCurrentFor(plan, ctx.thisWeek());
    const week = { plan_week: plan.week_start, plan_current: current };
    const oldPlan = fill(MESSAGES.CHECK_PLAN_OLD_PLAN, { date: plan.week_start });
    const say = (message: string): string => (current ? message : `${message} ${oldPlan}`);

    if (verdict.result === "on_plan") {
      const itemText = findItem(plan, verdict.plan_item)?.text ?? "";
      return {
        result: "on_plan",
        plan_item: verdict.plan_item,
        plan_item_text: itemText,
        ...week,
        message: say(
          fill(MESSAGES.CHECK_PLAN_ON_PLAN, {
            id: verdict.plan_item,
            text: itemInSentence(itemText),
          }),
        ),
      };
    }
    if (verdict.result === "small") {
      return {
        result: "small",
        ...week,
        message: say(fill(MESSAGES.CHECK_PLAN_SMALL, { n: String(plan.small_minutes) })),
      };
    }
    // Everything else, off_plan included should preClassify ever give it.
    return {
      result: "needs_judgement",
      rubric: guardRubric(plan, agent),
      ...week,
      message: say(MESSAGES.CHECK_PLAN_JUDGEMENT),
    };
  },
});
