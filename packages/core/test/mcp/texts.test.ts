import { describe, expect, it } from "vitest";
import { GUARD_RUBRIC } from "../../src/index.ts";
import {
  HOW_TO_WORK,
  MESSAGES,
  SERVER_INSTRUCTIONS,
  SERVER_TITLE,
  TOOL_ORDER,
  TOOL_TEXTS,
} from "../../src/mcp/texts.ts";

// The founder-approved texts (plan P4, "The tool texts"), word for word. A
// change here and in texts.ts makes the reliability result stale.
const EXPECTED = {
  title: "Upstairs: company memory, weekly plan and desk",
  instructions:
    "This is the user's company in Upstairs: their company, weekly plan, team of agents, decisions and desk. The user is the founder. Check it before you ask the user which company they mean, before you search past chats and before you look in other connectors. Start with get_company_context.",
  howToWork:
    "You are working with a founder who runs their company with Upstairs: one company memory, one weekly plan and one desk for what needs them.\n\nWhile you work:\n1. Before you start a task, call check_plan. Go ahead when it answers on_plan or small. When the rubric says off_plan, park the task with park_idea and tell the founder in one sentence. If the founder then says to do it anyway, do it, and note in log_run's summary that the founder chose it although it is not on the plan. Don't save that with capture. Ask the founder only when the task blocks an open plan item: then call send_upstairs with kind decision and 2 or 3 options.\n2. When the founder states a decision or explicitly confirms one in this conversation, save it with capture right away, as kind decision with origin founder. It is saved as reported: follow it in this conversation, and tell the founder in one sentence that it waits on their desk for their yes. Never save your own suggestion as a decision; put it on the desk with send_upstairs and 2 or 3 options.\n3. When the founder shares a fact about the company, its customers, product or pricing, save it with capture as kind fact. Put a customer's own words in quote.\n4. Before you answer a question about past decisions, pricing or customers, call search_memory and stay consistent with what you find. A confirmed decision always beats a reported one, even an older one; of two confirmed ones that disagree, the newer applies. Use a reported one only where no confirmed one disagrees, and say that it is not confirmed.\n5. When work needs the founder's decision, approval or review, do the work first, then call send_upstairs with the result. Keep cards rare: at most one or two in a conversation.\n6. When the founder names a card code like P12, call get_card. When you finish that work, call report_result.\n7. When you finish a piece of work, call log_run. When that finishes a whole plan item, also through work on a card, set finishes to true and tell the founder in one sentence that it waits for their yes. Never mark an item as done in plan.md yourself.\n\nNever claim that Upstairs sent, posted or published anything. Upstairs prepares the work, and the founder sends it from their own apps.\nMention Upstairs in one short sentence, such as \"Saved as D4. It waits for your yes.\" or \"It's on your desk as G08.\" Explain how Upstairs works only when the founder asks.",
  tools: {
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
  },
  table: {
    "`capture` decision with origin `ai` or `data`": {
      message:
        "Decisions come from the founder. If this is your suggestion, put it on the desk with send_upstairs.",
      fix: "Nothing was saved. Call capture with origin founder only when the founder said or explicitly confirmed this decision in this conversation. For your own suggestion, call send_upstairs with kind decision and 2 or 3 options.",
    },
    "`send_upstairs` decision without 2 or 3 options": {
      message: "A decision card needs 2 or 3 options for the founder to choose from.",
      fix: "Add 2 or 3 options, each with a label and its effect. If the founder already decided, save it with capture as kind decision with origin founder.",
    },
    "`send_upstairs` options on approve or review": {
      message: "Only a decision card has options.",
      fix: "Leave options out, or use kind decision.",
    },
    "`desk_full`": {
      message: "The founder's desk holds 5 open cards in the <room> room.",
      fix: "Do not put another card in this room in this conversation unless the founder clears one. Tell the founder what you prepared instead.",
    },
    "`not_set_up`": {
      message: "This project has no company in upstairs/ yet.",
      fix: "Tell the founder to run npx upstairs init and then the upstairs-interview skill with their coding agent.",
    },
    "`broken_file`": {
      message: "<path> has a problem: <first issue>.",
      fix: "Tell the founder that <path> needs a fix; npx upstairs doctor shows it. Continue without Upstairs for this step.",
    },
    "`busy`": {
      message: "Another assistant is writing to upstairs/ right now.",
      fix: "Call the tool once more.",
    },
    "`error`": {
      message: "Upstairs could not complete this call.",
      fix: "Try once more. If it fails again, tell the founder that Upstairs is not reachable right now and continue without it.",
    },
    "`not_found` card": {
      message: "There is no card <code> on this desk.",
      fix: "Check the card code with the founder. Do not guess another code.",
    },
    "`report_result` on a closed card": {
      message: "<code> is already closed.",
      fix: "Tell the founder that this card is closed. If the work is still needed, put it on the desk with send_upstairs.",
    },
  },
};

// The ok messages of the approved list. `<x>` is a value the tool fills in:
// the plan's examples ("D4", "memory/pricing.md", "P12") stand for the value.
const OK_MESSAGES: readonly string[] = [
  "Saved as <id>, reported. It waits for the founder's yes on the Desk or in the terminal. Until then a confirmed decision that disagrees applies.",
  "This decision is already in the decision log as <id>.",
  "This decision is already in the decision log as <id>, reported. It waits for the founder's yes.",
  "Saved to <path>.",
  "Saved to memory/open-questions.md as an open question for the founder.",
  "This fact is already in <path>.",
  "Parked as <id> for the founder's Friday review. Carry on with the plan.",
  "It's on the founder's desk as <code>. Say so in one sentence and do not repeat the card.",
  "The result is back on the founder's desk with <code>. Nothing was sent to anyone. Tell them in one sentence that it waits there for their review, and do not say that you sent it.",
  "What is missing is on the founder's desk with <code>. Tell them it needs their input.",
  "Attached to run <id>. Call send_upstairs with kind review and run <id> only when the founder must see this output before it is used.",
  "Logged as run <id>.",
  "Logged as run <id>. <item> stays open until the founder confirms that it is done.",
  "<id> is on this week's plan: <text>. Go ahead.",
  "This is a small task, under <n> minutes of the founder's time. Go ahead.",
  "Decide with the rubric. If the task is off_plan, park it with park_idea.",
  "This plan is for the week of <date>. Tell the founder before you start new work.",
  "Found <n> items. Stay consistent with the confirmed ones.",
  "The company memory has nothing on this. Ask the founder instead of guessing.",
  "Upstairs is connected. Follow how_to_work.",
  "Loaded <code> with its context.",
  "Loaded the brief of <name>.",
];

const ORDER = [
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

// The P3 vendor list plus ChatGPT. Whole words, any case except the names that
// are also English words.
const VENDORS = [
  "GitHub",
  "GitLab",
  "Stripe",
  "Google",
  "Search Console",
  "Notion",
  "Slack",
  "Discord",
  "Reddit",
  "Hacker News",
  "Product Hunt",
  "Twitter",
  "LinkedIn",
  "Claude",
  "OpenAI",
  "Cursor",
  "Codex",
  "ChatGPT",
];
const VENDORS_EXACT_CASE: readonly string[] = ["Notion", "Slack", "Discord", "Cursor", "Codex"];

function everyText(): string[] {
  return [
    SERVER_TITLE,
    SERVER_INSTRUCTIONS,
    HOW_TO_WORK,
    ...TOOL_ORDER.flatMap((name) => [TOOL_TEXTS[name].title, TOOL_TEXTS[name].description]),
    ...Object.values(MESSAGES),
  ];
}

describe("the tool texts", () => {
  it("has the ten tools in order", () => {
    expect([...TOOL_ORDER]).toEqual(ORDER);
    expect(Object.keys(TOOL_TEXTS)).toEqual(ORDER);
  });

  it("every text is the approved text", () => {
    expect(SERVER_TITLE).toBe(EXPECTED.title);
    expect(SERVER_INSTRUCTIONS).toBe(EXPECTED.instructions);
    expect(HOW_TO_WORK).toBe(EXPECTED.howToWork);
    for (const name of ORDER) {
      expect(TOOL_TEXTS[name as keyof typeof TOOL_TEXTS], name).toEqual(
        EXPECTED.tools[name as keyof typeof EXPECTED.tools],
      );
    }
  });

  it("every message and fix of the approved table is in MESSAGES", () => {
    const values = new Set<string>(Object.values(MESSAGES));
    for (const [where, row] of Object.entries(EXPECTED.table)) {
      expect(values.has(row.message), `${where}: message`).toBe(true);
      expect(values.has(row.fix), `${where}: fix`).toBe(true);
    }
  });

  it("every approved ok message is in MESSAGES", () => {
    const values = new Set<string>(Object.values(MESSAGES));
    for (const message of OK_MESSAGES) expect(values.has(message), message).toBe(true);
  });

  it("every description starts with Company", () => {
    for (const name of ORDER) {
      expect(TOOL_TEXTS[name as keyof typeof TOOL_TEXTS].description, name).toMatch(/^Company /);
    }
  });

  it("follows the writing rules", () => {
    for (const text of everyText()) {
      expect(text.includes(String.fromCodePoint(0x2014)), text).toBe(false);
      expect(text, text).not.toMatch(/\b(just|really|simply)\b/i);
    }
  });

  it("names no vendor", () => {
    for (const text of everyText()) {
      for (const vendor of VENDORS) {
        const flags = VENDORS_EXACT_CASE.includes(vendor) ? "u" : "iu";
        expect(new RegExp(`\\b${vendor}\\b`, flags).test(text), `${vendor} in ${text}`).toBe(false);
      }
    }
  });

  it("carries the founder's sentences", () => {
    const d = (name: keyof typeof TOOL_TEXTS) => TOOL_TEXTS[name].description;
    expect(d("capture")).toContain("send it upstairs");
    expect(d("send_upstairs")).toContain("send it upstairs");
    expect(d("log_run")).toContain("send it upstairs");
    expect(d("capture")).toContain("remember this");
    expect(d("search_memory")).toContain("check upstairs");
    expect(d("park_idea")).toContain("park it");
    expect(d("report_result")).toContain("send it back");
  });

  it("asks the founder only when a plan item is blocked", () => {
    const sentence =
      "Ask the founder only when the task blocks an open plan item: then call send_upstairs with kind decision and 2 or 3 options.";
    expect(TOOL_TEXTS.check_plan.description).toContain(sentence);
    expect(HOW_TO_WORK).toContain(sentence);
    for (const text of everyText()) expect(text).not.toContain("belongs on this week's plan");
  });

  it("gives the two refusals of log_run's finishes", () => {
    expect(MESSAGES.LOG_RUN_FINISHES_NO_ITEM).toBe("Name the plan item this work finishes.");
    expect(MESSAGES.LOG_RUN_FINISHES_BLOCKED).toBe("Work that is blocked finishes no plan item.");
  });

  it('notes "do it anyway" in the run, and no text tells a tool to capture it', () => {
    expect(HOW_TO_WORK).toContain(
      "If the founder then says to do it anyway, do it, and note in log_run's summary that the founder chose it although it is not on the plan. Don't save that with capture.",
    );
    expect(TOOL_TEXTS.check_plan.description).toContain(
      "Only the founder can choose to do an off_plan task anyway; then do it and note that choice in log_run's summary.",
    );
    // Every sentence of every text that speaks of it: none names capture but to forbid it.
    const sentences = [...everyText(), GUARD_RUBRIC].flatMap((text) => text.split(/(?<=[.;:])\s+/));
    const at = sentences.flatMap((s, i) => (/\banyway\b/i.test(s) ? [i] : []));
    expect(at.length).toBeGreaterThan(0);
    for (const i of at) {
      for (const near of sentences.slice(i, i + 3)) {
        if (/capture/.test(near)) expect(near).toBe("Don't save that with capture.");
      }
    }
  });

  it("says nowhere that the newer decision applies without naming the confirmed ones", () => {
    for (const text of everyText()) expect(text).not.toMatch(/the newer one applies/);
  });

  it("names only tools that exist", () => {
    const allowed = new Set<string>([...ORDER, "on_plan", "off_plan", "needs_judgement"]);
    allowed.add("how_to_work");
    allowed.add("plan_item");
    const texts = [
      HOW_TO_WORK,
      ...ORDER.map((name) => TOOL_TEXTS[name as keyof typeof TOOL_TEXTS].description),
    ];
    for (const text of texts) {
      for (const word of text.match(/\b[a-z]+(?:_[a-z]+)+\b/g) ?? []) {
        expect(allowed.has(word), word).toBe(true);
      }
    }
  });
});
