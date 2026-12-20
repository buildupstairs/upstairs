import type { Company } from "@upstairs/core";
import type { RoleId } from "./roles.ts";

export type StageRoles = Readonly<Record<Company["stage"], readonly RoleId[]>>;

function freeze(table: Record<Company["stage"], readonly RoleId[]>): StageRoles {
  for (const ids of Object.values(table)) Object.freeze(ids);
  return Object.freeze(table);
}

/** The roles upstairs proposes for each floor, in the order it proposes them. */
export const STAGE_ROLES: StageRoles = freeze({
  1: ["research", "builder", "content-writer"],
  2: ["research", "builder", "launch-community", "content-writer"],
  3: ["builder", "growth-seo", "support", "content-writer"],
  4: ["builder", "reviewer-qa", "growth-seo", "support", "content-writer"],
  5: ["builder", "reviewer-qa", "growth-seo", "support", "ops-light"],
  6: ["builder", "reviewer-qa", "growth-seo", "support", "ops-light"],
});
