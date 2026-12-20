import { z } from "zod";
import { ROOMS } from "../../agent.ts";
import { defineTool, ToolFailure } from "../frame.ts";
import { fill } from "../messages.ts";
import { DESK_LIMIT, openInRoom } from "../store.ts";
import { blockText } from "../text.ts";
import { MESSAGES } from "../texts.ts";
import {
  checkPlanItem,
  findAgent,
  line,
  planId,
  runId,
  slug,
  text,
  writtenSource,
} from "./shared.ts";

const option = z.object({ label: line(2, 60), effect: line(3, 240) });

const input = z
  .object({
    kind: z.enum(["decision", "approve", "review"]),
    room: z.enum(ROOMS),
    title: line(3, 120),
    why_now: line(3, 240),
    // Checked again after cleaning, which can drop characters.
    content: text(1, 8000).transform(blockText).pipe(z.string().min(1)),
    // 2 or 3 for a decision, none for the other kinds: checked below, so the
    // refusal can steer the assistant. An empty list counts as none.
    options: z.array(option).max(3).optional(),
    agent: slug.optional(),
    plan_item: planId.optional(),
    run: runId.optional(),
  })
  .superRefine((sent, ctx) => {
    const count = sent.options?.length ?? 0;
    // Review Focus 1: a decision the founder made lands here as "send it
    // upstairs"; the refusal names capture.
    if (sent.kind === "decision" && count < 2) {
      ctx.addIssue({
        code: "custom",
        path: ["options"],
        message: MESSAGES.DECISION_OPTIONS_MESSAGE,
        params: { fix: MESSAGES.DECISION_OPTIONS_FIX },
      });
    }
    if (sent.kind !== "decision" && count > 0) {
      ctx.addIssue({
        code: "custom",
        path: ["options"],
        message: MESSAGES.OPTIONS_NOT_ALLOWED_MESSAGE,
        params: { fix: MESSAGES.OPTIONS_NOT_ALLOWED_FIX },
      });
    }
  });

type Sent = z.output<typeof input>;

/**
 * The card text (call 194): `Why now: <why_now>`, `Run: <run>` when the call
 * names a run, a blank line and the prepared work, and for a decision a blank
 * line, `Options:` and one numbered line per option.
 */
function cardText(sent: Sent): string {
  const head = [
    `Why now: ${sent.why_now}`,
    ...(sent.run === undefined ? [] : [`Run: ${sent.run}`]),
  ];
  const parts = [head.join("\n"), sent.content];
  if (sent.kind === "decision" && sent.options !== undefined) {
    const options = sent.options.map((o, i) => `${i + 1}. ${o.label}: ${o.effect}`);
    parts.push(["Options:", ...options].join("\n"));
  }
  return parts.join("\n\n");
}

/**
 * Puts a card with prepared work on the founder's desk. Upstairs sends
 * nothing (principle 3): the card waits there for the founder. A room with
 * DESK_LIMIT open decision, approve and review cards takes no more.
 */
export const sendUpstairs = defineTool({
  name: "send_upstairs",
  readOnly: false,
  input,
  needs: ["desk", "runs"],
  async run(sent, ctx, state, issues) {
    const agent =
      sent.agent === undefined ? undefined : findAgent(state.agents, sent.agent, issues);
    if (sent.plan_item !== undefined) checkPlanItem(state.plan, sent.plan_item);
    if (sent.run !== undefined && !state.runs.some((r) => r.id === sent.run)) {
      throw new ToolFailure(
        "not_found",
        fill(MESSAGES.RUN_NOT_FOUND_MESSAGE, { id: sent.run }),
        MESSAGES.RUN_NOT_FOUND_FIX,
      );
    }
    if (openInRoom(state.desk, sent.room) >= DESK_LIMIT) {
      throw new ToolFailure(
        "desk_full",
        fill(MESSAGES.DESK_FULL_MESSAGE, { room: sent.room }),
        MESSAGES.DESK_FULL_FIX,
      );
    }

    const code = await ctx.store.apply({
      kind: "card",
      room: sent.room,
      card: {
        date: ctx.today(),
        kind: sent.kind,
        ...(agent === undefined ? {} : { agent: agent.slug }),
        ...(sent.plan_item === undefined ? {} : { plan_item: sent.plan_item }),
        source: writtenSource(ctx.source(), agent === undefined ? {} : { agent: agent.slug }),
        title: sent.title,
        text: cardText(sent),
      },
    });
    return { code, message: fill(MESSAGES.SEND_UPSTAIRS_SENT, { code }) };
  },
});
