import type { Agent, Company } from "@upstairs/core";
import { defaultSchedule } from "./budget.ts";
import { ROLES, type RoleTemplate } from "./roles.ts";
import { STAGE_CAPS } from "./stage-caps.ts";
import { STAGE_ROLES } from "./stages.ts";

function toAgent(role: RoleTemplate, capEur: number, schedule: string): Agent {
  return {
    slug: role.id,
    role: role.id,
    name: role.default_name,
    room: role.room,
    goal: role.goal,
    metric: { ...role.metric },
    budget: { monthly_eur: capEur },
    schedule,
    skills: [...role.skills],
    connections: [...role.connections],
    job: role.job,
  };
}

/** The team for the company's floor. Throws when the stage table names a role that does not exist. */
export function proposeTeam(company: Company): Agent[] {
  const ids = STAGE_ROLES[company.stage];
  const roles = ids.map((id) => {
    const role = ROLES.find((r) => r.id === id);
    if (!role)
      throw new Error(`Floor ${company.stage} names the role "${id}", which does not exist.`);
    return role;
  });
  const caps = STAGE_CAPS[company.stage];
  return roles.map((role) => {
    const cap = caps.find((c) => c.id === role.id);
    return toAgent(role, cap?.capEur ?? 0, defaultSchedule(cap?.runs ?? 0, cap?.where ?? "cloud"));
  });
}
