import { z } from "zod";
import { isPlanCurrentFor } from "../../plan-logic.ts";
import { defineTool } from "../frame.ts";
import { fill } from "../messages.ts";
import { blockText, normaliseText } from "../text.ts";
import { MESSAGES } from "../texts.ts";
import { findAgent, line, slug, text } from "./shared.ts";

/**
 * Parks an idea for the founder's Friday review. An idea that says the same
 * as an open parked idea (`normaliseText`) is that idea and is not parked
 * again; a done or dropped idea does not count. A new idea belongs to the
 * plan's week when the plan is current (a plan for a later week counts),
 * else to the founder's current week, so it comes up on that week's Friday.
 */
export const parkIdea = defineTool({
  name: "park_idea",
  readOnly: false,
  input: z.object({
    // Checked again after cleaning, which can drop characters.
    idea: text(3, 600).transform(blockText).pipe(z.string().min(3)),
    reason: line(3, 200),
    agent: slug.optional(),
  }),
  needs: ["parked"],
  async run(input, ctx, state, issues) {
    const agent =
      input.agent === undefined ? undefined : findAgent(state.agents, input.agent, issues);
    const key = normaliseText(input.idea);
    const same =
      key === ""
        ? undefined
        : state.parked.find((p) => p.status === "open" && normaliseText(p.text) === key);
    if (same) {
      return {
        id: same.id,
        duplicate: true,
        message: fill(MESSAGES.PARK_IDEA_PARKED, { id: same.id }),
      };
    }

    const thisWeek = ctx.thisWeek();
    const id = await ctx.store.apply({
      kind: "parked",
      idea: {
        date: ctx.today(),
        ...(agent === undefined ? {} : { agent: agent.slug }),
        plan_week: isPlanCurrentFor(state.plan, thisWeek) ? state.plan.week_start : thisWeek,
        reason: input.reason,
        text: input.idea,
      },
    });
    return { id, duplicate: false, message: fill(MESSAGES.PARK_IDEA_PARKED, { id }) };
  },
});
