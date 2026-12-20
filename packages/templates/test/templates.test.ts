import { statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ROOMS,
  isSlug,
  parseAgent,
  parseSchedule,
  renderAgent,
  type Company,
} from "@upstairs/core";
import {
  FOUNDER_PHRASES,
  INPUT_STARVED_ROLES,
  defaultSchedule,
  OUTWARD,
  ROLES,
  STAGE_ROLES,
  founderPhrases,
  leavesSendingToFounder,
  STAGE_CAPS,
  proposeTeam,
  roleTarget,
} from "../src/index.ts";

/** packages/skills, found from this file so the test runs from any folder. */
const SKILLS_DIR = join(import.meta.dirname, "..", "..", "skills");

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

const role = (id: string) => {
  const r = ROLES.find((x) => x.id === id);
  if (!r) throw new Error(`no role ${id}`);
  return r;
};

function company(stage: Company["stage"]): Company {
  return {
    name: "Lumen",
    offer: "Invoices for freelancers",
    audience: "Freelancers",
    stage,
    numbers: {},
    voice: "Plain and warm",
    constraints: {},
    tools: [],
    notes: "",
  };
}
const STAGES = [1, 2, 3, 4, 5, 6] as const;
const slugs = (s: Company["stage"]) => proposeTeam(company(s)).map((a) => a.slug);

describe("templates", () => {
  it("has the eight V1 roles", () => {
    expect(ROLES.map((r) => r.id)).toEqual([
      "builder",
      "reviewer-qa",
      "growth-seo",
      "content-writer",
      "support",
      "launch-community",
      "research",
      "ops-light",
    ]);
    for (const r of ROLES) {
      expect(isSlug(r.id)).toBe(true);
      expect(ROOMS).toContain(r.room);
      expect(Object.keys(r.runs).length).toBeGreaterThan(0);
    }
    const by = Object.fromEntries(ROLES.map((r) => [r.id, r]));
    expect(by["growth-seo"]?.metric).toEqual({ source: "search_console", key: "clicks_7d" });
    expect(by["builder"]?.connections).toEqual(["github"]);
    expect(by["support"]?.room).toBe("company");
  });

  it("proposes three to five roles for every floor", () => {
    for (const s of STAGES) {
      const n = proposeTeam(company(s)).length;
      expect(n).toBeGreaterThanOrEqual(3);
      expect(n).toBeLessThanOrEqual(5);
    }
  });

  it("only names roles that exist", () => {
    const ids = new Set(ROLES.map((r) => r.id));
    for (const s of STAGES) for (const id of STAGE_ROLES[s]) expect(ids.has(id)).toBe(true);
  });

  it("gives floor 1 research, builder and content-writer", () => {
    expect(slugs(1)).toEqual(["research", "builder", "content-writer"]);
  });

  it("gives floor 3 builder, growth-seo, support and content-writer", () => {
    expect(slugs(3)).toEqual(["builder", "growth-seo", "support", "content-writer"]);
  });

  it("every role skill exists in packages/skills", () => {
    for (const r of ROLES) {
      for (const skill of r.skills) {
        expect(isFile(join(SKILLS_DIR, skill, "SKILL.md")), `${r.id}: ${skill}`).toBe(true);
      }
    }
  });

  it("gives every role at least two job skills", () => {
    for (const r of ROLES) {
      expect(r.skills.filter((s) => s !== "writing-rules").length, r.id).toBeGreaterThanOrEqual(2);
      expect(new Set(r.skills).size, r.id).toBe(r.skills.length);
    }
  });

  it("gives every role its tested skills", () => {
    expect(Object.fromEntries(ROLES.map((r) => [r.id, r.skills]))).toEqual({
      builder: ["pr-plan", "test-first", "pr-description", "writing-rules"],
      "reviewer-qa": ["review-pr", "bug-report", "writing-rules"],
      "growth-seo": ["seo-brief", "page-audit", "writing-rules"],
      "content-writer": ["article-writing", "landing-copy", "changelog-post", "writing-rules"],
      support: ["support-reply", "faq-entry", "writing-rules"],
      "launch-community": ["community-post", "launch-checklist", "writing-rules"],
      research: ["interview-summary", "competitor-snapshot", "writing-rules"],
      "ops-light": ["weekly-review", "meeting-notes", "writing-rules"],
    });
  });

  it("attaches writing-rules to every role that writes", () => {
    // builder writes pull request texts, reviewer-qa writes bug reports.
    for (const id of [
      "builder",
      "reviewer-qa",
      "content-writer",
      "growth-seo",
      "support",
      "launch-community",
      "research",
      "ops-light",
    ]) {
      expect(role(id).skills, id).toContain("writing-rules");
    }
  });

  it("gives the goals the P2 reviews asked for", () => {
    expect(role("builder").goal).toBe(
      "Open three small pull requests this week that move the plan forward, ready for you to merge.",
    );
    expect(role("reviewer-qa").goal).toBe(
      "Review every pull request this week within one working day and report each issue with steps to repeat it.",
    );
    expect(role("support").goal).toBe(
      "Prepare an answer within one working day for every customer question you share this week.",
    );
    expect(role("growth-seo").goal).toBe(
      "Audit three pages for one search query each this week and propose the changes, ready for you to make.",
    );
    expect(role("research").goal).toBe(
      "Summarise every customer conversation you share this week and name the problems that came up most.",
    );
    expect(role("ops-light").goal).toBe(
      "Finish the recurring tasks on this week's plan and list what you could not do, with the reason.",
    );
  });

  it("gives every role a goal for this week", () => {
    // upstairs-team-builder rule 5: a goal says what is counted "this week".
    for (const r of ROLES) expect(r.goal, r.id).toContain("this week");
  });

  it("gives jobs that promise only what the role's skills do", () => {
    expect(role("content-writer").job).toBe(
      "Writes the pages and articles that explain the product to the people it is for. Drafts in your voice, uses only the facts you give it and leaves publishing to you.",
    );
    expect(role("research").job).toBe(
      "Turns customer conversations into short summaries: what they tried, what stopped them and what they said in their own words. Flags patterns across conversations and compares competitors on the facts you collect.",
    );
    expect(role("growth-seo").job).toBe(
      "Finds the search terms your customers use and audits the pages that should rank for them. Proposes changes in order of impact, for you to make, and checks the result a week later.",
    );
    expect(role("ops-light").job).toBe(
      "Keeps the small recurring jobs moving: filing, tidy-ups and drafts of follow-ups and reminders for you to send. Does only what is on the weekly plan and lists anything it could not finish.",
    );
  });

  it("keeps the metric keys", () => {
    expect(Object.fromEntries(ROLES.map((r) => [r.id, r.metric.key]))).toEqual({
      builder: "merged_prs_7d",
      "reviewer-qa": "issues_found_7d",
      "growth-seo": "clicks_7d",
      "content-writer": "pieces_drafted_7d",
      support: "tickets_answered_7d",
      "launch-community": "posts_drafted_7d",
      research: "interviews_summarised_7d",
      "ops-light": "tasks_done_7d",
    });
  });

  it("gives three roles a weekly target", () => {
    expect(roleTarget("builder")).toBe(3);
    expect(roleTarget("content-writer")).toBe(2);
    expect(roleTarget("launch-community")).toBe(3);
    const withTarget = ["builder", "content-writer", "launch-community"];
    for (const r of ROLES) {
      if (!withTarget.includes(r.id)) expect(roleTarget(r.id), r.id).toBeNull();
      expect(r.target).toBe(roleTarget(r.id));
    }
    expect(roleTarget("nope")).toBeNull();
  });

  it("counts drafts for the writing roles", () => {
    const m = (id: string) => ROLES.find((r) => r.id === id)?.metric;
    expect(m("content-writer")).toEqual({ source: "tasks", key: "pieces_drafted_7d" });
    expect(m("launch-community")).toEqual({ source: "tasks", key: "posts_drafted_7d" });
  });

  it("freezes the stage table", () => {
    expect(Object.isFrozen(STAGE_ROLES)).toBe(true);
    for (const s of STAGES) expect(Object.isFrozen(STAGE_ROLES[s]), `floor ${s}`).toBe(true);
  });

  it("names no vendor", () => {
    const vendors = /GitHub|Stripe|Google|Search Console|Claude|OpenAI|Notion|Slack/i;
    for (const r of ROLES) {
      for (const text of [r.title, r.default_name, r.job, r.goal]) {
        expect(text).not.toMatch(vendors);
      }
    }
  });

  it("proposes agents that render and parse", () => {
    for (const a of proposeTeam(company(3))) {
      const parsed = parseAgent(renderAgent(a), `upstairs/agents/${a.slug}.md`);
      expect(parsed.ok).toBe(true);
      if (parsed.ok) {
        expect(parsed.value).toEqual(a);
      }
    }
  });

  it("writes the template id as the role", () => {
    for (const s of STAGES) {
      for (const a of proposeTeam(company(s))) {
        expect(a.role).toBe(a.slug);
        expect(ROLES.map((r) => r.id)).toContain(a.role);
      }
    }
    expect(proposeTeam(company(3)).map((a) => a.role)).toEqual([
      "builder",
      "growth-seo",
      "support",
      "content-writer",
    ]);
  });

  it("names every role by its role, 'Head of ...'", () => {
    for (const r of ROLES) expect(r.default_name, r.id).toMatch(/^Head of [A-Z][a-z]+$/);
    expect(role("growth-seo").default_name).toBe("Head of Growth");
    expect(role("builder").default_name).toBe("Head of Engineering");
  });

  it("gives every floor's proposed team distinct names", () => {
    for (const s of STAGES) {
      const names = STAGE_ROLES[s].map((id) => role(id).default_name);
      expect(new Set(names).size, `floor ${s}`).toBe(names.length);
    }
  });

  it("every slug equals its role id", () => {
    for (const r of ROLES) expect(isSlug(r.id), r.id).toBe(true);
  });

  it("uses distinct names", () => {
    expect(new Set(ROLES.map((r) => r.default_name)).size).toBe(ROLES.length);
  });

  it("defaultSchedule follows the runs a cap pays for (D8)", () => {
    const table: [number, string][] = [
      [0, "wed 09:00"],
      [1, "wed 09:00"],
      [2, "tue,thu 09:00"],
      [3, "mon,wed,fri 09:00"],
      [4, "mon,tue,thu,fri 09:00"],
      [5, "weekdays 09:00"],
      [6, "weekdays 09:00, 14:00"],
      [10, "weekdays 09:00, 14:00"],
      [11, "weekdays 09:00, 12:00, 15:00"],
      [20, "weekdays 09:00, 12:00, 15:00"],
    ];
    for (const [runs, line] of table) {
      expect(defaultSchedule(runs, "cloud"), String(runs)).toBe(line);
      expect(parseSchedule(line), line).not.toBeNull();
    }
    expect(defaultSchedule(2, "coding_tool")).toBe("weekdays 09:00");
  });

  it("proposes the input-starved roles at €0 in the own tool on every floor, and keeps a cloud agent on each (decision 715)", () => {
    for (const stage of STAGES) {
      const team = proposeTeam(company(stage));
      for (const a of team.filter((x) =>
        (INPUT_STARVED_ROLES as readonly string[]).includes(x.role),
      )) {
        expect(a.budget.monthly_eur, a.slug).toBe(0);
        expect(a.schedule, a.slug).toBe("weekdays 09:00");
      }
      expect(
        team.some((a) => a.budget.monthly_eur > 0),
        `floor ${stage}`,
      ).toBe(true);
      expect(STAGE_CAPS[stage].some((c) => c.where === "cloud" && c.capEur > 0)).toBe(true);
    }
    expect(defaultSchedule(3, "own_tool")).toBe("weekdays 09:00");
  });

  it("proposeTeam sets each schedule from its cap's runs and place", () => {
    for (const stage of STAGES) {
      const team = proposeTeam(company(stage));
      const caps = STAGE_CAPS[stage];
      for (const a of team) {
        const c = caps.find((x) => x.id === a.slug);
        expect(a.schedule, a.slug).toBe(defaultSchedule(c?.runs ?? 0, c?.where ?? "cloud"));
      }
    }
  });

  it("leaves sending to the founder", () => {
    // Principles 3 and 4: the founder publishes, sends, posts, merges, deploys,
    // ships, releases, replies, emails, pushes, pays, spends, buys, charges, refunds, submits,
    // tweets, announces, uploads, launches and goes live. Only these exact phrases may use one
    // of those words; the last three use "post" as a noun.
    // The phrases and the stems live in src/phrases.ts, where the interview's
    // checks of a fitted goal and job read them too (call 263).
    const allowed = FOUNDER_PHRASES;
    const outward = OUTWARD;
    // The stems catch every form of each verb.
    for (const word of [
      "ships",
      "shipped",
      "releases",
      "released",
      "reply to",
      "replies to",
      "replied",
      "replying",
      "emails",
      "e-mailed",
      "pushes",
      "pushed",
      "pays",
      "paying",
      "paid",
    ]) {
      expect(`Then it ${word} them.`, word).toMatch(outward);
    }
    const texts = ROLES.flatMap((r) => [r.goal, r.job]);
    for (const text of texts) {
      const rest = allowed.reduce((t, phrase) => t.split(phrase).join(""), text);
      expect(rest).not.toMatch(outward);
    }
    // No phrase stays on the list once no text needs it.
    for (const phrase of allowed) {
      expect(
        texts.some((t) => t.includes(phrase)),
        phrase,
      ).toBe(true);
    }
  });

  it("keeps the ten phrases and the stems in one place", () => {
    expect(FOUNDER_PHRASES).toEqual([
      "ready for you to merge",
      "ready for you to publish",
      "for you to send",
      "before it merges",
      "leaves publishing to you",
      "You send the replies",
      "You publish.",
      "Prepares launch posts and replies",
      "drafts a post for each",
      "Prepare three posts",
    ]);
    expect(Object.isFrozen(FOUNDER_PHRASES)).toBe(true);
    expect(OUTWARD.flags).toBe("i");
  });

  it("finds the phrases a text holds, word for word and in the list's order", () => {
    expect(founderPhrases(role("content-writer").job)).toEqual(["leaves publishing to you"]);
    expect(founderPhrases(role("launch-community").job)).toEqual([
      "You publish.",
      "Prepares launch posts and replies",
      "drafts a post for each",
    ]);
    expect(founderPhrases(role("builder").job)).toEqual([]);
    // Word for word: another case is another text.
    expect(founderPhrases("you send the replies")).toEqual([]);
  });

  it("leaves sending to the founder only outside the phrases", () => {
    expect(leavesSendingToFounder("Draft two pieces this week, ready for you to publish.")).toBe(
      true,
    );
    expect(leavesSendingToFounder("Publish two articles this week.")).toBe(false);
    expect(leavesSendingToFounder("Get three articles published this week.")).toBe(false);
    expect(leavesSendingToFounder("Answers questions from paying customers.")).toBe(false);
    // A phrase in another case is not the phrase.
    expect(leavesSendingToFounder("Leaves publishing to you.")).toBe(false);
    // Taking a phrase out never joins the words around it into a stem.
    expect(leavesSendingToFounder("pa" + "You publish." + "id")).toBe(true);
    // The nouns go first: a phrase cut out cannot join two words into an exempt noun.
    expect(leavesSendingToFounder("blog" + "You publish." + "post")).toBe(false);
  });

  it("refuses the contact verbs and going live with words between", () => {
    for (const text of [
      "Reach out to five design studios this week.",
      "Contact ten leads this week and book three calls.",
      "Respond to every support ticket this week.",
      "Message 20 prospects on LinkedIn this week.",
      "Schedules three newsletters this week.",
      "Mail the newsletter this week.",
      "Invite ten customers to the beta this week.",
      "Notify customers about the outage this week.",
      "Get two articles live this week.",
      "Makes the articles live this week.",
    ]) {
      expect(leavesSendingToFounder(text), text).toBe(false);
    }
  });

  it("keeps the nouns beside the contact verbs", () => {
    for (const text of [
      "Writes the content schedule for the app.",
      "Drafts the responses for you to send.",
      "Grows the mailing list through the blog.",
      "Sharpens the messaging for studios.",
    ]) {
      expect(leavesSendingToFounder(text), text).toBe(true);
    }
    // "release" stays a verb form, so "the release schedule" falls back: fail closed.
    expect(leavesSendingToFounder("Writes the release schedule for the app.")).toBe(false);
  });

  it("ends the live phrase at a sentence's end", () => {
    expect(
      leavesSendingToFounder("Makes the onboarding guides. Live chat questions go to you."),
    ).toBe(true);
    for (const text of [
      "Makes the onboarding guides; live help stays with you.",
      "Gets the docs ready, live sessions stay yours.",
    ]) {
      expect(leavesSendingToFounder(text), text).toBe(true);
    }
    expect(leavesSendingToFounder("Makes the articles live this week.")).toBe(false);
  });

  it("refuses Schedule and Share as a sentence's first word", () => {
    for (const text of [
      "Schedule three newsletters this week.",
      "Share two articles on LinkedIn this week.",
      "SHARE two articles this week.",
      "Draft two guides. Schedule them for Monday.",
      "Draft two guides!\nshare them on Friday.",
      "You publish. Share the best one.",
    ]) {
      expect(leavesSendingToFounder(text), text).toBe(false);
    }
    // Inside a sentence the noun passes, and "share" stays the named gap.
    for (const text of [
      "Keeps the content schedule.",
      "Summarise every customer conversation you share this week.",
      "Sharpens the shareable guides.",
    ]) {
      expect(leavesSendingToFounder(text), text).toBe(true);
    }
    for (const r of ROLES) {
      expect(leavesSendingToFounder(r.goal), r.id).toBe(true);
      expect(leavesSendingToFounder(r.job), r.id).toBe(true);
    }
  });

  it("refuses prefixed verbs, money verbs and going live", () => {
    for (const text of [
      "Reposts the best articles on LinkedIn this week.",
      "Republishes the guides this week.",
      "Resends the overdue invoices this week.",
      "Spends the ad budget on search ads this week.",
      "Buys two ad slots this week.",
      "Refunds every customer you name this week.",
      "Charges the overdue invoices this week.",
      "Launches the campaign this week.",
      "Submits the VAT return this week.",
      "Tweets three threads this week.",
      "Announces the new plan on LinkedIn this week.",
      "Schedules three articles to go live this week.",
      "Overpays the vendor.",
      "Overspends the budget.",
      "Underpaid the vendor.",
      "Publishes the go-live page.",
      "It has gone live.",
      "Make live the new page.",
      "It is making live the page.",
      "Crossposts the guide.",
      "Then re-send it.",
      "Autopublish the guide.",
      "Prepay the vendor.",
      "It bought a domain.",
      "It spent the budget.",
      "Uploads the file.",
      "It went live today.",
      "It is launching soon.",
      "It was posted.",
      "She replied.",
    ]) {
      expect(leavesSendingToFounder(text), text).toBe(false);
    }
  });

  it("exempts the idiom pay attention and nothing else about paying", () => {
    for (const text of [
      "Pays close attention to the waitlist",
      "paying special attention to",
      "paid attention",
    ]) {
      expect(leavesSendingToFounder(text), text).toBe(true);
    }
    for (const text of [
      "pays the bill",
      "paying customers",
      "Pays for the ads",
      "pays the invoice",
      "paid ads",
    ]) {
      expect(leavesSendingToFounder(text), text).toBe(false);
    }
  });

  it("keeps ordinary words and document nouns", () => {
    for (const text of [
      "Writes in short sentences for studios.",
      "Builds the payments page for the shop.",
      "Writes the release notes for the app.",
      "Moves the data to Postgres.",
      "Runs payroll checks.",
      "Writes in the present tense.",
      "Drafts two blog posts this week.",
      "Handles the pushback on the launch plan.",
      "Will postpone the press release.",
      "Writes social posts and an announcement.",
    ]) {
      expect(leavesSendingToFounder(text), text).toBe(true);
    }
  });

  it("is deterministic", () => {
    expect(proposeTeam(company(4))).toEqual(proposeTeam(company(4)));
  });
});
