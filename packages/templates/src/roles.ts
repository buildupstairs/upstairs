import type { Room } from "@upstairs/core";

export type RunKind = "light" | "writing" | "code";

export type RoleTemplate = {
  id: string;
  title: string;
  room: Room;
  default_name: string;
  job: string;
  goal: string;
  metric: { source: string; key: string };
  /** The weekly number that meets the goal, or null when the goal names none (decision 441). */
  target: number | null;
  /** Expected runs a week by run kind; budget.ts prices them. */
  runs: Readonly<Partial<Record<RunKind, number>>>;
  skills: readonly string[];
  connections: readonly string[];
};

const ROLE_LIST = [
  {
    id: "builder",
    title: "Builder",
    room: "product",
    default_name: "Head of Engineering",
    job: "Builds the next item on the plan in small pull requests. Writes the test first, keeps each change small enough to review in one sitting and stops to ask when the plan is unclear.",
    goal: "Open three small pull requests this week that move the plan forward, ready for you to merge.",
    metric: { source: "github", key: "merged_prs_7d" },
    target: 3,
    runs: { code: 9 },
    skills: ["pr-plan", "test-first", "pr-description", "writing-rules"],
    connections: ["github"],
  },
  {
    id: "reviewer-qa",
    title: "Reviewer and QA",
    room: "product",
    default_name: "Head of Quality",
    job: "Reviews every change before it merges and tries the product the way a new customer would. Reports what is broken, with steps to repeat it, and adds a test for each bug found.",
    goal: "Review every pull request this week within one working day and report each issue with steps to repeat it.",
    metric: { source: "github", key: "issues_found_7d" },
    target: null,
    runs: { code: 6, writing: 2 },
    skills: ["review-pr", "bug-report", "writing-rules"],
    connections: ["github"],
  },
  {
    id: "growth-seo",
    title: "Growth and SEO",
    room: "growth",
    default_name: "Head of Growth",
    job: "Finds the search terms your customers use and audits the pages that should rank for them. Proposes changes in order of impact, for you to make, and checks the result a week later.",
    goal: "Audit three pages for one search query each this week and propose the changes, ready for you to make.",
    metric: { source: "search_console", key: "clicks_7d" },
    target: null,
    runs: { writing: 5 },
    skills: ["seo-brief", "page-audit", "writing-rules"],
    connections: ["search_console"],
  },
  {
    id: "content-writer",
    title: "Content writer",
    room: "growth",
    default_name: "Head of Content",
    job: "Writes the pages and articles that explain the product to the people it is for. Drafts in your voice, uses only the facts you give it and leaves publishing to you.",
    goal: "Draft two pieces this week, ready for you to publish.",
    metric: { source: "tasks", key: "pieces_drafted_7d" },
    target: 2,
    runs: { writing: 4 },
    skills: ["article-writing", "landing-copy", "changelog-post", "writing-rules"],
    connections: [],
  },
  {
    id: "support",
    title: "Support",
    room: "company",
    default_name: "Head of Support",
    job: "Reads incoming customer questions and prepares a clear answer for each. Notes the questions that keep coming back so the product or the docs can fix them. You send the replies.",
    goal: "Prepare an answer within one working day for every customer question you share this week.",
    metric: { source: "tasks", key: "tickets_answered_7d" },
    target: null,
    runs: { light: 10, writing: 1 },
    skills: ["support-reply", "faq-entry", "writing-rules"],
    connections: [],
  },
  {
    id: "launch-community",
    title: "Launch and community",
    room: "growth",
    default_name: "Head of Community",
    job: "Prepares launch posts and replies where your customers already talk. Finds the places that fit, drafts a post for each and keeps a list of what worked. You publish.",
    goal: "Prepare three posts this week for places where your customers talk, ready for you to publish.",
    metric: { source: "tasks", key: "posts_drafted_7d" },
    target: 3,
    runs: { writing: 4 },
    skills: ["community-post", "launch-checklist", "writing-rules"],
    connections: [],
  },
  {
    id: "research",
    title: "Research",
    room: "product",
    default_name: "Head of Research",
    job: "Turns customer conversations into short summaries: what they tried, what stopped them and what they said in their own words. Flags patterns across conversations and compares competitors on the facts you collect.",
    goal: "Summarise every customer conversation you share this week and name the problems that came up most.",
    metric: { source: "tasks", key: "interviews_summarised_7d" },
    target: null,
    runs: { writing: 4 },
    skills: ["interview-summary", "competitor-snapshot", "writing-rules"],
    connections: [],
  },
  {
    id: "ops-light",
    title: "Operations",
    room: "company",
    default_name: "Head of Operations",
    job: "Keeps the small recurring jobs moving: filing, tidy-ups and drafts of follow-ups and reminders for you to send. Does only what is on the weekly plan and lists anything it could not finish.",
    goal: "Finish the recurring tasks on this week's plan and list what you could not do, with the reason.",
    metric: { source: "tasks", key: "tasks_done_7d" },
    target: null,
    runs: { light: 10 },
    skills: ["weekly-review", "meeting-notes", "writing-rules"],
    connections: [],
  },
] as const satisfies readonly RoleTemplate[];

/** The id of a role in ROLES. The stage table uses it, so a wrong id does not compile. */
export type RoleId = (typeof ROLE_LIST)[number]["id"];

export const ROLES: readonly RoleTemplate[] = ROLE_LIST;

/**
 * Roles that need the founder's own input (customer mail, sources, search data), so they default
 * to the founder's own AI tool at €0 (decision 715, spec 6.4).
 */
export const INPUT_STARVED_ROLES: readonly RoleId[] = ["growth-seo", "support", "research"];

/** The weekly target of a role, or null when it has none or the role is unknown. */
export function roleTarget(roleId: string): number | null {
  return ROLES.find((r) => r.id === roleId)?.target ?? null;
}
