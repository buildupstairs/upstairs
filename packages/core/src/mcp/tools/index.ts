import type { Tool, ToolName } from "../frame.ts";
import { TOOL_ORDER } from "../texts.ts";
import { capture } from "./capture.ts";
import { checkPlan } from "./check-plan.ts";
import { getAgentBrief } from "./get-agent-brief.ts";
import { getCard } from "./get-card.ts";
import { getCompanyContext } from "./get-company-context.ts";
import { logRun } from "./log-run.ts";
import { parkIdea } from "./park-idea.ts";
import { reportResult } from "./report-result.ts";
import { searchMemory } from "./search-memory.ts";
import { sendUpstairs } from "./send-upstairs.ts";

/** Each tool by its name: a name without its tool does not compile. */
const BY_NAME: Readonly<Record<ToolName, Tool>> = {
  get_company_context: getCompanyContext,
  search_memory: searchMemory,
  get_agent_brief: getAgentBrief,
  get_card: getCard,
  check_plan: checkPlan,
  park_idea: parkIdea,
  capture,
  send_upstairs: sendUpstairs,
  report_result: reportResult,
  log_run: logRun,
};

/** The ten tools, in the order the server lists them (TOOL_ORDER, spec 6.6). */
export const TOOLS: readonly Tool[] = TOOL_ORDER.map((name) => BY_NAME[name]);
