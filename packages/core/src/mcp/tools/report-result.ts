import { z } from "zod";
import { reportedItemText } from "../../reported.ts";
import type { Run } from "../../runs.ts";
import { defineTool, ToolFailure, type ToolContext } from "../frame.ts";
import { fill } from "../messages.ts";
import { blockText, runText } from "../text.ts";
import { MESSAGES } from "../texts.ts";
import { cardCode, checkAnswerRoom, line, runId, text, writtenSource } from "./shared.ts";

type Status = "ready" | "blocked";

/** The heading of a result block (call 194): finished work, or what is missing. */
const HEADING: Readonly<Record<Status, string>> = { ready: "### Result", blocked: "### Blocked" };
/** A run's status after its result: a ready result means the run is done. */
const RUN_STATUS: Readonly<Record<Status, Run["status"]>> = { ready: "done", blocked: "blocked" };
/** "Correct the input and call report_result again." */
const CARD_OR_RUN_FIX = fill(MESSAGES.INPUT_FIX, {
  path: MESSAGES.INPUT_WHOLE_FIX,
  tool: "report_result",
});

const input = z
  .object({
    card: cardCode.optional(),
    run: runId.optional(),
    status: z.enum(["ready", "blocked"]),
    // Checked again after cleaning, which can drop characters.
    content: text(1, 8000).transform(blockText).pipe(z.string().min(1)),
    output: line(1, 500).optional(),
  })
  .superRefine((sent, ctx) => {
    // Exactly one of the two: the result goes to one card or to one run. The
    // frame gives a custom message as it is only with params, so the fix is
    // here: the general one for the whole input.
    if ((sent.card === undefined) === (sent.run === undefined)) {
      ctx.addIssue({
        code: "custom",
        path: [],
        message: MESSAGES.CARD_OR_RUN_MESSAGE,
        params: { fix: CARD_OR_RUN_FIX },
      });
    }
  });

type Sent = z.output<typeof input>;

/**
 * The block report_result appends: `### Result, <today>, <source>` or
 * `### Blocked, <today>, <source>`, a blank line and the content. On a card,
 * which has no output field, an `Output: <output>` line comes before the
 * content; a run keeps its output in its own field.
 */
function resultBlock(sent: Sent, ctx: ToolContext, onCard: boolean): string {
  const heading = `${HEADING[sent.status]}, ${ctx.today()}, ${writtenSource(ctx.source())}`;
  const output = onCard && sent.output !== undefined ? [`Output: ${sent.output}`] : [];
  return [heading, ...output, sent.content].join("\n\n");
}

/**
 * Attaches the result of the assistant's work to an open desk card, which
 * stays open for the founder to review (call 194), or to a logged run, whose
 * status and output it sets. A closed card takes no result: the work goes
 * back on the desk with send_upstairs.
 */
export const reportResult = defineTool({
  name: "report_result",
  readOnly: false,
  input,
  needs: ["desk", "runs"],
  async run(sent, ctx, state) {
    if (sent.card !== undefined) {
      const wanted = sent.card;
      const card = state.desk.find((c) => c.code === wanted);
      if (!card) {
        throw new ToolFailure(
          "not_found",
          fill(MESSAGES.CARD_NOT_FOUND_MESSAGE, { code: wanted }),
          MESSAGES.CARD_NOT_FOUND_FIX,
        );
      }
      if (card.status !== "open") {
        throw new ToolFailure(
          "invalid_input",
          fill(MESSAGES.CARD_CLOSED_MESSAGE, { code: wanted }),
          MESSAGES.CARD_CLOSED_FIX,
        );
      }
      const code = await ctx.store.apply({
        kind: "card_block",
        code: wanted,
        block: resultBlock(sent, ctx, true),
      });
      const message =
        sent.status === "ready" ? MESSAGES.REPORT_RESULT_READY : MESSAGES.REPORT_RESULT_BLOCKED;
      return { card: code, message: fill(message, { code }) };
    }

    // The input check let through only a call with exactly one of the two.
    const wanted = sent.run;
    if (wanted === undefined) throw new Error("report_result got neither a card nor a run");
    const run = state.runs.find((r) => r.id === wanted);
    if (run === undefined) {
      throw new ToolFailure(
        "not_found",
        fill(MESSAGES.RUN_NOT_FOUND_MESSAGE, { id: wanted }),
        MESSAGES.RUN_NOT_FOUND_FIX,
      );
    }
    const content = runText(sent.content);
    const block = resultBlock({ ...sent, content }, ctx, false);
    // A blocked result withdraws the run's report, so no answer follows it.
    if (sent.status === "ready" && reportedItemText(run) !== undefined) {
      checkAnswerRoom("report_result", "content", content, `${run.text}\n\n${block}`);
    }
    const id = await ctx.store.apply({
      kind: "run_block",
      id: wanted,
      status: RUN_STATUS[sent.status],
      ...(sent.output === undefined ? {} : { output: sent.output }),
      block,
    });
    return { run: id, message: fill(MESSAGES.REPORT_RESULT_RUN, { id }) };
  },
});
