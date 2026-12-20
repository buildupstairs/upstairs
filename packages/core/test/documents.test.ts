import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  isSlug,
  parseAgent,
  parseCompany,
  parseMemory,
  parsePlan,
  PlanSchema,
  renderAgent,
  renderCompany,
  renderMemory,
  renderPlan,
  type Company,
  type Result,
} from "../src/index.ts";

const dir = new URL("./fixtures/lumen/upstairs/", import.meta.url);
const read = (name: string): string => readFileSync(new URL(name, dir), "utf8");

function value<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return result.value;
}

const companyText = read("company.md");

describe("documents", () => {
  it("round-trips every fixture", () => {
    const company = read("company.md");
    expect(renderCompany(value(parseCompany(company, "company.md")))).toBe(company);
    const plan = read("plan.md");
    expect(renderPlan(value(parsePlan(plan, "plan.md")))).toBe(plan);
    const agent = read("agents/juno.md");
    expect(renderAgent(value(parseAgent(agent, "agents/juno.md")))).toBe(agent);
    const memory = read("memory/customers.md");
    expect(renderMemory(value(parseMemory(memory, "memory/customers.md")))).toBe(memory);
  });

  it("keeps umlauts and the euro sign in the company offer", () => {
    expect(value(parseCompany(companyText, "company.md")).offer).toContain("Zürich");
    expect(value(parseCompany(companyText, "company.md")).offer).toContain("€");
  });

  it("keeps an emoji in the company offer through a write and a read", () => {
    const company = value(parseCompany(companyText, "company.md"));
    const withEmoji: Company = { ...company, offer: `${company.offer} 🍵` };
    const back = value(parseCompany(renderCompany(withEmoji), "company.md"));
    expect(back.offer).toBe(withEmoji.offer);
    expect(back).toEqual(withEmoji);
  });

  it("parses a plan with CRLF line endings and a leading BOM like the clean text", () => {
    const plan = read("plan.md");
    const crlf = "\uFEFF" + plan.replace(/\n/g, "\r\n");
    expect(value(parsePlan(crlf, "plan.md"))).toEqual(value(parsePlan(plan, "plan.md")));
  });

  it("round-trips a value", () => {
    const c: Company = {
      name: "Nova",
      offer: "Tea",
      audience: "Everyone",
      stage: 1,
      numbers: {},
      voice: "Calm",
      constraints: {},
      tools: [],
      notes: "",
    };
    expect(value(parseCompany(renderCompany(c), "company.md"))).toEqual(c);
  });

  it("names an unknown key", () => {
    const result = parseCompany(companyText.replace("voice:", "goall: x\nvoice:"), "company.md");
    expect(result).toEqual({
      ok: false,
      issues: [{ path: "company.md", message: "unknown key goall" }],
    });
  });

  it("reports an empty frontmatter instead of throwing", () => {
    const result = parseCompany("---\n---\n", "company.md");
    expect(result.ok).toBe(false);
  });

  it("refuses stage 7", () => {
    const result = parseCompany(companyText.replace("stage: 3", "stage: 7"), "company.md");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.message.startsWith("stage:")).toBe(true);
  });

  it("refuses a week start that is not a Monday", () => {
    const result = parsePlan(read("plan.md").replace("2026-11-09", "2026-11-10"), "plan.md");
    expect(result).toEqual({
      ok: false,
      issues: [{ path: "plan.md", message: "week_start: 2026-11-10 is not a Monday" }],
    });
  });

  it("refuses duplicate plan item ids", () => {
    const result = parsePlan(read("plan.md").replace("id: P2", "id: P1"), "plan.md");
    expect(result).toEqual({
      ok: false,
      issues: [{ path: "plan.md", message: "items: P1 is used twice" }],
    });
  });

  it("checks a plan value with the same strict schema parsePlan uses", () => {
    const plan = value(parsePlan(read("plan.md"), "plan.md"));
    expect(PlanSchema.safeParse(plan).success).toBe(true);
    const twice = { ...plan, items: [plan.items[0], { ...plan.items[1], id: "P1" }] };
    const dup = PlanSchema.safeParse(twice);
    expect(dup.success).toBe(false);
    expect(dup.error?.issues.map((i) => i.message)).toEqual(["P1 is used twice"]);
    const extra = PlanSchema.safeParse({ ...plan, owner: "x" });
    expect(extra.success).toBe(false);
    expect(extra.error?.issues[0]?.code).toBe("unrecognized_keys");
  });

  it("defaults small_minutes to 30", () => {
    expect(value(parsePlan(read("plan.md"), "plan.md")).small_minutes).toBe(30);
  });

  it("takes the agent slug from the file name", () => {
    const text = read("agents/juno.md");
    expect(value(parseAgent(text, "upstairs/agents/juno.md")).slug).toBe("juno");
    expect(parseAgent(text, "upstairs/agents/Juno Bot.md")).toEqual({
      ok: false,
      issues: [
        {
          path: "upstairs/agents/Juno Bot.md",
          message: "file name must be a slug like growth-seo",
        },
      ],
    });
  });

  it("refuses Windows device names as slugs, with the same message", () => {
    const reserved = ["con", "prn", "aux", "nul", "com0", "com1", "com9", "lpt0", "lpt5", "lpt9"];
    for (const name of reserved) {
      expect(isSlug(name), name).toBe(false);
      expect(isSlug(name.toUpperCase()), name).toBe(false);
    }
    for (const name of ["con-x", "my-con", "console", "com10", "lpt", "auxiliary", "nul1"]) {
      expect(isSlug(name), name).toBe(true);
    }
    expect(parseAgent(read("agents/juno.md"), "upstairs/agents/con.md")).toEqual({
      ok: false,
      issues: [
        { path: "upstairs/agents/con.md", message: "file name must be a slug like growth-seo" },
      ],
    });
    expect(parseMemory(read("memory/customers.md"), "upstairs/memory/aux.md")).toEqual({
      ok: false,
      issues: [
        { path: "upstairs/memory/aux.md", message: "file name must be a slug like customers" },
      ],
    });
  });

  it("needs a real updated date and a slug file name in memory", () => {
    const text = read("memory/customers.md");
    expect(parseMemory(text.replace("2026-11-08", "2026-02-31"), "memory/customers.md")).toEqual({
      ok: false,
      issues: [{ path: "memory/customers.md", message: "updated: must be a date like 2026-11-08" }],
    });
    expect(parseMemory(text, "memory/Our Customers.md")).toEqual({
      ok: false,
      issues: [
        { path: "memory/Our Customers.md", message: "file name must be a slug like customers" },
      ],
    });
  });

  it("refuses an unknown room", () => {
    const result = parseAgent(
      read("agents/juno.md").replace("room: growth", "room: sales"),
      "agents/juno.md",
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues[0]?.message.startsWith("room:")).toBe(true);
  });
});
