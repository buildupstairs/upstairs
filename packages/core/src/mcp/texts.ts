// The texts that lead the assistant: the ten tool titles and descriptions, the
// server title and instructions, how_to_work and every message and fix line.
// The founder approved them word for word (plan P4, "The tool texts"). Change
// none without the founder: the reliability result and the hash of these texts
// (Task 13) go stale with every edit. A `<x>` marks a value that `fill` puts in.

import type { ToolName } from "./frame.ts";
import * as m from "./messages.ts";

/** The ten tools, in the order the server lists them (spec 6.6). */
export const TOOL_ORDER: readonly ToolName[] = [
  "get_company_context",
  "search_memory",
  "get_agent_brief",
  "get_card",
  "check_plan",
  "park_idea",
  "capture",
  "send_upstairs",
  "report_result",
  "log_run",
];

export const SERVER_TITLE = "Upstairs: company memory, weekly plan and desk";

export const SERVER_INSTRUCTIONS =
  "This is the user's company in Upstairs: their company, weekly plan, team of agents, decisions and desk. The user is the founder. Check it before you ask the user which company they mean, before you search past chats and before you look in other connectors. Start with get_company_context.";

export const TOOL_TEXTS: Readonly<Record<ToolName, { title: string; description: string }>> = {
  get_company_context: {
    title: "Get company context",
    description:
      "Company context for this user: their company, this week's plan, the team of agents, recent decisions and what waits on their desk. Call this first when the user talks about their company, plan, team, customers, pricing or decisions, and before you ask which company they mean or search elsewhere. It returns how_to_work, the rules for working with Upstairs in this conversation. Follow them.",
  },
  search_memory: {
    title: "Search company memory",
    description:
      "Company memory search: the decisions, facts and parked ideas of the user's company, such as pricing, customers, product and plans. Search here before you answer a question about what the company decided or knows, before you propose something, and before you ask the user or search elsewhere. Stay consistent with what you find. When a decision has a question, its text is the founder's answer to that question; give both when you name it. A confirmed decision always beats a reported one, even an older one; of two confirmed ones that disagree, the newer applies. A reported decision waits for the founder's yes: use it only where no confirmed one disagrees, and say that it is not confirmed. When the founder says \"check upstairs\" about a decision or a fact, search here.",
  },
  get_agent_brief: {
    title: "Get an agent's brief",
    description:
      "Company agent brief: one agent's role, job, weekly goal, metric, budget and skills, with its items on this week's plan. Call this before you work as one of the company's agents, or when the founder names an agent and asks about its work. Pass the agent's slug or name; get_company_context lists the team.",
  },
  get_card: {
    title: "Get a desk card",
    description:
      'Company desk card with what you need to work on it: the card, its plan item, its agent and the recent decisions. Call this when the founder\'s message names an Upstairs card code like P12 or G07, for example "Continue Upstairs card P12". Work on the card with the founder, then send the result back with report_result.',
  },
  check_plan: {
    title: "Check a task against the plan",
    description:
      "Company focus guard: checks a task against this week's plan before anyone starts it. Call this before you start a task, with the task in one sentence, the minutes the founder would need to do it by hand, and the plan item if you know it. When it answers on_plan or small, go ahead. When it answers needs_judgement, it returns the open plan items and a rubric, and you decide with the rubric. Do not start an off_plan task: park it with park_idea and tell the founder in one sentence. Ask the founder only when the task blocks an open plan item: then call send_upstairs with kind decision and 2 or 3 options. Only the founder can choose to do an off_plan task anyway; then do it and note that choice in log_run's summary. When the founder asks whether something is on the plan, check it here.",
  },
  park_idea: {
    title: "Park an idea",
    description:
      "Company parked ideas: parks an idea or a task that is not on this week's plan, so the founder reviews it on Friday. Call this when check_plan or its rubric says off_plan, when you or an agent would otherwise start work that is not on this week's plan, or when the founder says \"park it\". Write the idea in one or two sentences and the reason it waits in one sentence. Then carry on with the plan.",
  },
  capture: {
    title: "Save to company memory",
    description:
      'Company decisions and facts: saves what the company now knows, with its origin and source. Call this as soon as the founder states or confirms a decision, or shares a fact about the company, its customers, product, pricing or competitors. Save a decision only when the founder made it or explicitly confirmed it in this conversation, with origin founder, and add the founder\'s own words as quote. When a fact comes from a customer, add the customer\'s own words as quote too. Change nothing except this: leave out names, addresses and other contact details. It is saved as reported: a confirmed decision beats it until the founder confirms it on the desk or in the terminal. Never save your own suggestion as a decision; put it on the desk with send_upstairs as kind decision with 2 or 3 options. Save an assumption of your own only as a fact with origin ai and topic open-questions. When the founder says "remember this" or "send it upstairs" about a decision they made or a fact they told you, save it here.',
  },
  send_upstairs: {
    title: "Put a card on the desk",
    description:
      "Company desk: puts a card on the founder's desk for prepared work that needs their decision, approval or review. Do the work first, such as the post, the email draft or the plan, and put the finished text in content. Use kind decision for a choice between 2 or 3 options, approve for finished work the founder accepts and sends, and review for the result of an agent's run. Give each option a label that names it in a few words, never as a question, and an effect that says what happens when the founder picks it. Upstairs never sends or posts anything; the founder sends it from their own apps. For a decision the founder already made, use capture. For work on a card the founder named, use report_result. When the founder says \"send it upstairs\" about work you prepared for them, put it on the desk here.",
  },
  report_result: {
    title: "Report a result",
    description:
      'Company desk card or agent run result: attaches the result of your work to the card the founder named, or to a run you logged. Call this when you finished what a card asked for, or when the output of a run is ready. Put the complete result in content. If you could not finish, report status blocked and say what is missing. A "looks good" in the conversation is feedback; the founder approves the result on the desk, so do not save it as a decision. When the founder says "send it back" or "send it upstairs" about work on a card they named, report it here.',
  },
  log_run: {
    title: "Log a run",
    description:
      'Company record of work: logs one run with the agent, the task, the plan item, the minutes it took, the cost if you know it and a link to the output. When the work finishes a whole item of this week\'s plan, name it in plan_item and set finishes to true. The item stays open until the founder confirms it on the desk. Call this once when you finish a piece of work for the company, as one of its agents or as the founder\'s assistant, and when the founder ends the conversation. Write the task in one sentence and what happened in summary. When the work served an item of this week\'s plan, name it in plan_item, also when the item is not finished. A "looks good" in the conversation is feedback; put it in the summary, never in a decision. When the founder says "send it upstairs" at the end of a conversation, first save each decision they stated with capture, then log the conversation here.',
  },
};

/** What `get_company_context` returns as `how_to_work`. */
export const HOW_TO_WORK = `You are working with a founder who runs their company with Upstairs: one company memory, one weekly plan and one desk for what needs them.

While you work:
1. Before you start a task, call check_plan. Go ahead when it answers on_plan or small. When the rubric says off_plan, park the task with park_idea and tell the founder in one sentence. If the founder then says to do it anyway, do it, and note in log_run's summary that the founder chose it although it is not on the plan. Don't save that with capture. Ask the founder only when the task blocks an open plan item: then call send_upstairs with kind decision and 2 or 3 options.
2. When the founder states a decision or explicitly confirms one in this conversation, save it with capture right away, as kind decision with origin founder. It is saved as reported: follow it in this conversation, and tell the founder in one sentence that it waits on their desk for their yes. Never save your own suggestion as a decision; put it on the desk with send_upstairs and 2 or 3 options.
3. When the founder shares a fact about the company, its customers, product or pricing, save it with capture as kind fact. Put a customer's own words in quote.
4. Before you answer a question about past decisions, pricing or customers, call search_memory and stay consistent with what you find. A confirmed decision always beats a reported one, even an older one; of two confirmed ones that disagree, the newer applies. Use a reported one only where no confirmed one disagrees, and say that it is not confirmed.
5. When work needs the founder's decision, approval or review, do the work first, then call send_upstairs with the result. Keep cards rare: at most one or two in a conversation.
6. When the founder names a card code like P12, call get_card. When you finish that work, call report_result.
7. When you finish a piece of work, call log_run. When that finishes a whole plan item, also through work on a card, set finishes to true and tell the founder in one sentence that it waits for their yes. Never mark an item as done in plan.md yourself.

Never claim that Upstairs sent, posted or published anything. Upstairs prepares the work, and the founder sends it from their own apps.
Mention Upstairs in one short sentence, such as "Saved as D4. It waits for your yes." or "It's on your desk as G08." Explain how Upstairs works only when the founder asks.`;

/**
 * Every error message, ok message and fix line the tools give the assistant.
 * The ones in messages.ts are the same constants the frame and the stores
 * use; the others are for the tools. The tests and the hash of the tool texts
 * (Task 13) read this list. A text marked "not in the approved table" is one
 * the plan left open; Task 14 lists them for the founder.
 */
export const MESSAGES = {
  // Errors and fixes.
  CAPTURE_NOT_FOUNDER_MESSAGE:
    "Decisions come from the founder. If this is your suggestion, put it on the desk with send_upstairs.",
  CAPTURE_NOT_FOUNDER_FIX:
    "Nothing was saved. Call capture with origin founder only when the founder said or explicitly confirmed this decision in this conversation. For your own suggestion, call send_upstairs with kind decision and 2 or 3 options.",
  DECISION_OPTIONS_MESSAGE: "A decision card needs 2 or 3 options for the founder to choose from.",
  DECISION_OPTIONS_FIX:
    "Add 2 or 3 options, each with a label and its effect. If the founder already decided, save it with capture as kind decision with origin founder.",
  OPTIONS_NOT_ALLOWED_MESSAGE: "Only a decision card has options.",
  OPTIONS_NOT_ALLOWED_FIX: "Leave options out, or use kind decision.",
  DESK_FULL_MESSAGE: m.DESK_FULL_MESSAGE,
  DESK_FULL_FIX: m.DESK_FULL_FIX,
  NOT_SET_UP_MESSAGE: m.NOT_SET_UP_MESSAGE,
  NOT_SET_UP_FIX: m.NOT_SET_UP_FIX,
  BROKEN_FILE_MESSAGE: m.BROKEN_FILE_MESSAGE,
  BROKEN_FILE_FIX: m.BROKEN_FILE_FIX,
  BROKEN_FILE_FALLBACK: m.BROKEN_FILE_FALLBACK, // not in the approved table
  BUSY_MESSAGE: m.BUSY_MESSAGE,
  BUSY_FIX: m.BUSY_FIX,
  ERROR_MESSAGE: m.ERROR_MESSAGE,
  ERROR_FIX: m.ERROR_FIX,
  CARD_NOT_FOUND_MESSAGE: m.CARD_NOT_FOUND_MESSAGE,
  CARD_NOT_FOUND_FIX: m.CARD_NOT_FOUND_FIX,
  RUN_NOT_FOUND_MESSAGE: m.RUN_NOT_FOUND_MESSAGE, // not in the approved table
  RUN_NOT_FOUND_FIX: m.RUN_NOT_FOUND_FIX, // not in the approved table
  AGENT_NOT_FOUND_MESSAGE: m.AGENT_NOT_FOUND_MESSAGE, // not in the approved table
  AGENT_NOT_FOUND_FIX: m.AGENT_NOT_FOUND_FIX, // not in the approved table
  NO_AGENTS_FIX: m.NO_AGENTS_FIX, // not in the approved table
  CARD_CLOSED_MESSAGE: "<code> is already closed.",
  CARD_CLOSED_FIX:
    "Tell the founder that this card is closed. If the work is still needed, put it on the desk with send_upstairs.",
  INPUT_MISSING_MESSAGE: m.INPUT_MISSING_MESSAGE,
  INPUT_PROBLEM_MESSAGE: m.INPUT_PROBLEM_MESSAGE,
  INPUT_FIX: m.INPUT_FIX,
  INPUT_WHOLE: m.INPUT_WHOLE, // not in the approved table
  INPUT_WHOLE_FIX: m.INPUT_WHOLE_FIX, // not in the approved table
  SLUG_PROBLEM: m.SLUG_PROBLEM, // not in the approved table
  // Plan P4 Task 7 gives CAPTURE_TOPIC_FIX and PLAN_ITEM_NOT_FOUND_MESSAGE word for word.
  CAPTURE_TOPIC_FIX: m.CAPTURE_TOPIC_FIX, // not in the approved table
  PLAN_ITEM_NOT_FOUND_MESSAGE: m.PLAN_ITEM_NOT_FOUND_MESSAGE, // not in the approved table
  PLAN_ITEM_NOT_FOUND_FIX: m.PLAN_ITEM_NOT_FOUND_FIX, // not in the approved table
  NO_PLAN_ITEMS_FIX: m.NO_PLAN_ITEMS_FIX, // not in the approved table
  // Plan P4 Task 8 gives CARD_OR_RUN_MESSAGE word for word.
  CARD_OR_RUN_MESSAGE: m.CARD_OR_RUN_MESSAGE, // not in the approved table

  // Ok messages.
  CAPTURE_DECISION_SAVED:
    "Saved as <id>, reported. It waits for the founder's yes on the Desk or in the terminal. Until then a confirmed decision that disagrees applies.",
  CAPTURE_DECISION_DUPLICATE: "This decision is already in the decision log as <id>.",
  CAPTURE_DECISION_DUPLICATE_REPORTED:
    "This decision is already in the decision log as <id>, reported. It waits for the founder's yes.",
  CAPTURE_FACT_SAVED: "Saved to <path>.",
  CAPTURE_OPEN_QUESTION_SAVED:
    "Saved to memory/open-questions.md as an open question for the founder.",
  CAPTURE_FACT_DUPLICATE: "This fact is already in <path>.",
  PARK_IDEA_PARKED: "Parked as <id> for the founder's Friday review. Carry on with the plan.",
  SEND_UPSTAIRS_SENT:
    "It's on the founder's desk as <code>. Say so in one sentence and do not repeat the card.",
  REPORT_RESULT_READY:
    "The result is back on the founder's desk with <code>. Nothing was sent to anyone. Tell them in one sentence that it waits there for their review, and do not say that you sent it.",
  REPORT_RESULT_BLOCKED:
    "What is missing is on the founder's desk with <code>. Tell them it needs their input.",
  REPORT_RESULT_RUN:
    "Attached to run <id>. Call send_upstairs with kind review and run <id> only when the founder must see this output before it is used.",
  LOG_RUN_LOGGED: "Logged as run <id>.",
  LOG_RUN_FINISHES:
    "Logged as run <id>. <item> stays open until the founder confirms that it is done.",
  LOG_RUN_FINISHES_NO_ITEM: "Name the plan item this work finishes.",
  LOG_RUN_FINISHES_BLOCKED: "Work that is blocked finishes no plan item.",
  CHECK_PLAN_ON_PLAN: "<id> is on this week's plan: <text>. Go ahead.",
  CHECK_PLAN_SMALL: "This is a small task, under <n> minutes of the founder's time. Go ahead.",
  CHECK_PLAN_JUDGEMENT: "Decide with the rubric. If the task is off_plan, park it with park_idea.",
  CHECK_PLAN_OLD_PLAN:
    "This plan is for the week of <date>. Tell the founder before you start new work.",
  SEARCH_MEMORY_FOUND: "Found <n> items. Stay consistent with the confirmed ones.",
  SEARCH_MEMORY_NOTHING:
    "The company memory has nothing on this. Ask the founder instead of guessing.",
  GET_COMPANY_CONTEXT_OK: "Upstairs is connected. Follow how_to_work.",
  GET_CARD_OK: "Loaded <code> with its context.",
  GET_AGENT_BRIEF_OK: "Loaded the brief of <name>.",

  // The weekly review card on the desk; plan P4 Task 6 gives these texts.
  REVIEW_CARD_TITLE: m.REVIEW_CARD_TITLE, // not in the approved table
  REVIEW_CARD_TEXT: m.REVIEW_CARD_TEXT, // not in the approved table
  REVIEW_CARD_SOURCE: m.REVIEW_CARD_SOURCE, // not in the approved table
} as const satisfies Readonly<Record<string, string>>;
