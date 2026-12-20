/**
 * Every text the tool frame and the stores give the assistant, one constant
 * per text, in this one module. `<x>` marks a value that `fill` puts in. The
 * tool texts lead the assistant, and so do these: the MESSAGES export of
 * texts.ts re-exports them, and the writing-rules test, the vendor test and
 * the hash of the tool texts cover them there. This module imports nothing, so
 * the stores and the frame both use it without an import cycle.
 */

/** A company or plan file is missing, so the project was never set up. */
export const NOT_SET_UP_MESSAGE = "This project has no company in upstairs/ yet.";
export const NOT_SET_UP_FIX =
  "Tell the founder to run npx upstairs init and then the upstairs-interview skill with their coding agent.";

/** A file the tool needs does not parse. */
export const BROKEN_FILE_MESSAGE = "<path> has a problem: <first issue>.";
export const BROKEN_FILE_FIX =
  "Tell the founder that <path> needs a fix; npx upstairs doctor shows it. Continue without Upstairs for this step.";
/** The `<first issue>` of a file that did not load when the store reports no issue for it. */
export const BROKEN_FILE_FALLBACK = "the file did not load";

/** Another server holds the write lock. */
export const BUSY_MESSAGE = "Another assistant is writing to upstairs/ right now.";
export const BUSY_FIX = "Call the tool once more.";

/** A room holds 5 open decision, approve and review cards (call 196, call 211). */
export const DESK_FULL_MESSAGE = "The founder's desk holds 5 open cards in the <room> room.";
export const DESK_FULL_FIX =
  "Do not put another card in this room in this conversation unless the founder clears one. Tell the founder what you prepared instead.";

/** Anything the frame did not expect. It never shows the error itself. */
export const ERROR_MESSAGE = "Upstairs could not complete this call.";
export const ERROR_FIX =
  "Try once more. If it fails again, tell the founder that Upstairs is not reachable right now and continue without it.";

export const CARD_NOT_FOUND_MESSAGE = "There is no card <code> on this desk.";
export const CARD_NOT_FOUND_FIX =
  "Check the card code with the founder. Do not guess another code.";

export const RUN_NOT_FOUND_MESSAGE = "There is no run <id> in the run log.";
export const RUN_NOT_FOUND_FIX = "Check the run id with the founder. Do not guess another id.";

/** No agent of the team has this slug or name. `<agents>` lists the slugs. */
export const AGENT_NOT_FOUND_MESSAGE = "There is no agent <agent> on this team.";
export const AGENT_NOT_FOUND_FIX = "Use one of: <agents>.";
/** The fix when the team has no agent to name. */
export const NO_AGENTS_FIX =
  "The team has no agents yet. Work as the founder's assistant without an agent.";

/** Input that does not pass the tool's schema, as in the V1 frame. */
export const INPUT_MISSING_MESSAGE = "<path> is missing";
export const INPUT_PROBLEM_MESSAGE = "<path>: <zod message>";
export const INPUT_FIX = "Correct <path> and call <tool> again.";
/** The `<path>` of an input problem that is not in one field. */
export const INPUT_WHOLE = "input";
export const INPUT_WHOLE_FIX = "the input";
/** The `<zod message>` for a field that must be a slug, such as an agent. */
export const SLUG_PROBLEM = "must be a slug: lower-case letters and digits joined by dashes";

/** The fix of `capture` for a fact without a usable topic: the topic names its memory file. */
export const CAPTURE_TOPIC_FIX = "Add a topic like customers, product, pricing or competitors.";

/** A card names a plan item that plan.md does not have. `<items>` lists the plan's ids. */
export const PLAN_ITEM_NOT_FOUND_MESSAGE = "<id> is not in this week's plan.";
export const PLAN_ITEM_NOT_FOUND_FIX = "Use one of: <items>, or leave plan_item out.";
/** The fix when the plan has no item to name. */
export const NO_PLAN_ITEMS_FIX = "This week's plan has no items yet. Leave plan_item out.";

/** `report_result` names neither a card nor a run, or both. Its fix is INPUT_FIX for the input. */
export const CARD_OR_RUN_MESSAGE = "Name a card or a run, one of the two.";

/**
 * The weekly card that asks the founder to review the parked ideas
 * (weekly-review.ts). Its text goes first, then one line per idea.
 */
export const REVIEW_CARD_TITLE = "Review parked ideas";
export const REVIEW_CARD_TEXT = "Parked ideas to review: keep, drop or plan each one.";
/** Who puts the review card on the desk: Upstairs itself, never an assistant. */
export const REVIEW_CARD_SOURCE = "upstairs focus guard";

/**
 * Puts the values into a template's `<x>` marks in one pass, so a value that
 * holds a mark itself stays as it is. A mark without a value stays too.
 */
export function fill(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(/<([a-z ]+)>/g, (mark, key: string) =>
    Object.hasOwn(values, key) ? (values[key] ?? mark) : mark,
  );
}
