// Written by the maintainers' pricing tools; do not edit by hand. Each floor's proposed team
// under the onboarding plan: each agent's monthly cap in euro, its runs a week and where it runs.
// proposeTeam reads it; the budget math behind it is not part of this package.
import type { Company } from "@upstairs/core";
import type { PlanAgentCap } from "./budget.ts";

export type StageCaps = Readonly<Record<Company["stage"], readonly Readonly<PlanAgentCap>[]>>;

function freeze(table: Record<Company["stage"], PlanAgentCap[]>): StageCaps {
  for (const caps of Object.values(table)) {
    for (const cap of caps) Object.freeze(cap);
    Object.freeze(caps);
  }
  return Object.freeze(table);
}

export const STAGE_CAPS: StageCaps = freeze({
  1: [
    { id: "research", capEur: 0, runs: 4, where: "own_tool" },
    { id: "builder", capEur: 0, runs: 9, where: "coding_tool" },
    { id: "content-writer", capEur: 4, runs: 4, where: "cloud" },
  ],
  2: [
    { id: "research", capEur: 0, runs: 4, where: "own_tool" },
    { id: "builder", capEur: 0, runs: 9, where: "coding_tool" },
    { id: "launch-community", capEur: 4, runs: 4, where: "cloud" },
    { id: "content-writer", capEur: 4, runs: 4, where: "cloud" },
  ],
  3: [
    { id: "builder", capEur: 0, runs: 9, where: "coding_tool" },
    { id: "growth-seo", capEur: 0, runs: 5, where: "own_tool" },
    { id: "support", capEur: 0, runs: 11, where: "own_tool" },
    { id: "content-writer", capEur: 4, runs: 4, where: "cloud" },
  ],
  4: [
    { id: "builder", capEur: 0, runs: 9, where: "coding_tool" },
    { id: "reviewer-qa", capEur: 0, runs: 8, where: "coding_tool" },
    { id: "growth-seo", capEur: 0, runs: 5, where: "own_tool" },
    { id: "support", capEur: 0, runs: 11, where: "own_tool" },
    { id: "content-writer", capEur: 4, runs: 4, where: "cloud" },
  ],
  5: [
    { id: "builder", capEur: 0, runs: 9, where: "coding_tool" },
    { id: "reviewer-qa", capEur: 0, runs: 8, where: "coding_tool" },
    { id: "growth-seo", capEur: 0, runs: 5, where: "own_tool" },
    { id: "support", capEur: 0, runs: 11, where: "own_tool" },
    { id: "ops-light", capEur: 2, runs: 10, where: "cloud" },
  ],
  6: [
    { id: "builder", capEur: 0, runs: 9, where: "coding_tool" },
    { id: "reviewer-qa", capEur: 0, runs: 8, where: "coding_tool" },
    { id: "growth-seo", capEur: 0, runs: 5, where: "own_tool" },
    { id: "support", capEur: 0, runs: 11, where: "own_tool" },
    { id: "ops-light", capEur: 2, runs: 10, where: "cloud" },
  ],
});
