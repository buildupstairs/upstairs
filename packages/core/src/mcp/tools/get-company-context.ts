import { z } from "zod";
import type { DeskCard } from "../../desk.ts";
import { floorName } from "../../floors.ts";
import { isPlanCurrentFor } from "../../plan-logic.ts";
import { reportsOf } from "../../reported.ts";
import { defineTool } from "../frame.ts";
import { fill } from "../messages.ts";
import { HOW_TO_WORK, MESSAGES } from "../texts.ts";
import { decisionItems } from "./shared.ts";

const DECISIONS = 10;
const CARDS = 10;

/** The open cards, newest first; desk.md holds them newest first, so a tie keeps its order. */
function openCards(desk: readonly DeskCard[]): { code: string; kind: string; title: string }[] {
  return desk
    .filter((card) => card.status === "open")
    .sort((a, b) => (a.date === b.date ? 0 : a.date < b.date ? 1 : -1))
    .slice(0, CARDS)
    .map(({ code, kind, title }) => ({ code, kind, title }));
}

/**
 * The company at a glance and the rules for working with Upstairs. A plan
 * for an earlier week is still given, with a sentence that says so. An open
 * item a run reported as finished says `reported_done` (row 7), so a second
 * tool does not start on it; a runs.md that does not read only costs the mark.
 */
export const getCompanyContext = defineTool({
  name: "get_company_context",
  readOnly: true,
  input: z.object({}),
  needs: ["decisions", "desk", "parked"],
  async run(_input, ctx, state) {
    const { company, plan } = state;
    const current = isPlanCurrentFor(plan, ctx.thisWeek());
    // The old-plan sentence of check_plan, after the ok message.
    const oldPlan = fill(MESSAGES.CHECK_PLAN_OLD_PLAN, { date: plan.week_start });
    const ok = MESSAGES.GET_COMPANY_CONTEXT_OK;
    const message = current ? ok : `${ok} ${oldPlan}`;
    const runs = state.runs ?? [];

    return {
      company: {
        name: company.name,
        offer: company.offer,
        audience: company.audience,
        stage: company.stage,
        floor: floorName(company.stage),
        numbers: company.numbers,
        voice: company.voice,
        about: company.notes.trim(),
      },
      plan: {
        week_start: plan.week_start,
        current,
        ...(plan.quarter_goal === undefined ? {} : { quarter_goal: plan.quarter_goal }),
        small_minutes: plan.small_minutes,
        open: plan.items
          .filter((item) => !item.done)
          .map((item) => ({
            id: item.id,
            text: item.text,
            ...(item.agent === undefined ? {} : { agent: item.agent }),
            ...(reportsOf(item, runs).length === 0 ? {} : { reported_done: true }),
          })),
        done: plan.items.filter((item) => item.done).map(({ id, text }) => ({ id, text })),
        notes: plan.notes.trim(),
      },
      team: state.agents.map(({ slug, name, role, room, goal }) => ({
        slug,
        name,
        role,
        room,
        goal,
      })),
      decisions: decisionItems(state.decisions, state.desk, DECISIONS),
      desk: openCards(state.desk),
      parked_open: state.parked.filter((idea) => idea.status === "open").length,
      memory: state.memory.map(({ slug, title, updated }) => ({ topic: slug, title, updated })),
      how_to_work: HOW_TO_WORK,
      message,
    };
  },
});
