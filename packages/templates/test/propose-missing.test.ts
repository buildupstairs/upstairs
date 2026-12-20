import { describe, expect, it, vi } from "vitest";
import type { Company } from "@upstairs/core";
import { proposeTeam } from "../src/propose.ts";

// The stage table is typed by role id, so a wrong id does not compile. This
// replaces the table with one that names a role that does not exist, to prove
// proposeTeam throws instead of proposing a smaller team.
vi.mock("../src/stages.ts", () => ({
  STAGE_ROLES: { 1: ["research", "no-such-role"] },
}));

const company: Company = {
  name: "Lumen",
  offer: "Invoices for freelancers",
  audience: "Freelancers",
  stage: 1,
  numbers: {},
  voice: "Plain and warm",
  constraints: {},
  tools: [],
  notes: "",
};

describe("proposeTeam", () => {
  it("throws when the stage table names a role that does not exist", () => {
    expect(() => proposeTeam(company)).toThrow('Floor 1 names the role "no-such-role"');
  });
});
