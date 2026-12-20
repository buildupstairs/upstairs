import { describe, expect, it } from "vitest";
import { proposeTeam, runsPerWeek, STAGE_CAPS, STAGE_ROLES } from "../src/index.ts";

// STAGE_CAPS comes from the maintainers' pricing tools, which check it against their budget math.
// Here: it fits the floors and roles of this package, and proposeTeam takes its caps from it.

const company = (stage: 1 | 2 | 3 | 4 | 5 | 6) => ({ stage }) as Parameters<typeof proposeTeam>[0];

describe("STAGE_CAPS", () => {
  it("names each floor's roles in STAGE_ROLES' order", () => {
    for (const stage of [1, 2, 3, 4, 5, 6] as const) {
      expect(STAGE_CAPS[stage].map((c) => c.id)).toEqual([...STAGE_ROLES[stage]]);
    }
  });

  it("gives roles in the coding tool or the founder's own tool no cap and their full runs", () => {
    for (const stage of [1, 2, 3, 4, 5, 6] as const) {
      for (const c of STAGE_CAPS[stage].filter((x) => x.where !== "cloud")) {
        expect(c.capEur, c.id).toBe(0);
        expect(c.runs, c.id).toBe(runsPerWeek(c.id));
      }
    }
  });

  it("is frozen", () => {
    expect(Object.isFrozen(STAGE_CAPS)).toBe(true);
    expect(Object.isFrozen(STAGE_CAPS[3])).toBe(true);
    expect(Object.isFrozen(STAGE_CAPS[3][0])).toBe(true);
  });

  it("sets each proposed agent's monthly budget from its floor's caps", () => {
    for (const stage of [1, 2, 3, 4, 5, 6] as const) {
      const team = proposeTeam(company(stage));
      expect(team.map((a) => a.budget.monthly_eur)).toEqual(STAGE_CAPS[stage].map((c) => c.capEur));
    }
  });
});
