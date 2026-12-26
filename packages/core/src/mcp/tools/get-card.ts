import { z } from "zod";
import { defineTool, ToolFailure } from "../frame.ts";
import { fill } from "../messages.ts";
import { MESSAGES } from "../texts.ts";
import { cardCode, decisionItems } from "./shared.ts";

const DECISIONS = 5;

/**
 * One desk card with what the assistant needs to work on it: its plan item
 * and its agent when they are still there, the company and the decisions, the
 * confirmed ones first. A closed card is given too; its status says it is closed.
 */
export const getCard = defineTool({
  name: "get_card",
  readOnly: true,
  input: z.object({ card: cardCode }),
  needs: ["desk", "decisions"],
  async run(input, _ctx, state) {
    const card = state.desk.find((c) => c.code === input.card);
    if (!card) {
      throw new ToolFailure(
        "not_found",
        fill(MESSAGES.CARD_NOT_FOUND_MESSAGE, { code: input.card }),
        MESSAGES.CARD_NOT_FOUND_FIX,
      );
    }
    const item = state.plan.items.find((i) => i.id === card.plan_item);
    const agent = state.agents.find((a) => a.slug === card.agent);

    return {
      card: {
        code: card.code,
        kind: card.kind,
        status: card.status,
        date: card.date,
        title: card.title,
        text: card.text,
        ...(card.agent === undefined ? {} : { agent: card.agent }),
        ...(card.plan_item === undefined ? {} : { plan_item: card.plan_item }),
        source: card.source,
      },
      ...(item ? { plan_item: { id: item.id, text: item.text, done: item.done } } : {}),
      ...(agent
        ? { agent: { slug: agent.slug, name: agent.name, role: agent.role, goal: agent.goal } }
        : {}),
      company: { name: state.company.name, offer: state.company.offer },
      decisions: decisionItems(state.decisions, state.desk, DECISIONS),
      message: fill(MESSAGES.GET_CARD_OK, { code: card.code }),
    };
  },
});
