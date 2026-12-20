import { z } from "zod";
import { readDocument } from "./document.ts";
import { renderFrontmatter } from "./frontmatter.ts";
import { ok, type Result } from "./result.ts";

const ConstraintsSchema = z
  .object({
    monthly_budget_eur: z.number().nonnegative().optional(),
    hours_per_week: z.number().nonnegative().optional(),
  })
  .strict();

const CompanyFrontmatter = z
  .object({
    name: z.string().min(1),
    offer: z.string(),
    audience: z.string(),
    stage: z.number().int().min(1).max(6),
    numbers: z.record(z.string(), z.number()).default({}),
    voice: z.string(),
    constraints: ConstraintsSchema.default({}),
    tools: z.array(z.string()).default([]),
  })
  .strict();

export const CompanySchema = CompanyFrontmatter.extend({ notes: z.string() });

export type Company = {
  name: string;
  offer: string;
  audience: string;
  stage: 1 | 2 | 3 | 4 | 5 | 6;
  numbers: Record<string, number>;
  voice: string;
  constraints: { monthly_budget_eur?: number; hours_per_week?: number };
  tools: string[];
  notes: string;
};

export function parseCompany(text: string, path: string): Result<Company> {
  const doc = readDocument(text, path, CompanyFrontmatter);
  if (!doc.ok) return doc;
  const d = doc.value.data;
  const constraints: Company["constraints"] = {};
  if (d.constraints.monthly_budget_eur !== undefined) {
    constraints.monthly_budget_eur = d.constraints.monthly_budget_eur;
  }
  if (d.constraints.hours_per_week !== undefined) {
    constraints.hours_per_week = d.constraints.hours_per_week;
  }
  return ok({
    name: d.name,
    offer: d.offer,
    audience: d.audience,
    stage: d.stage as Company["stage"],
    numbers: d.numbers,
    voice: d.voice,
    constraints,
    tools: d.tools,
    notes: doc.value.body,
  });
}

export function renderCompany(value: Company): string {
  const data: Record<string, unknown> = {
    name: value.name,
    offer: value.offer,
    audience: value.audience,
    stage: value.stage,
  };
  if (Object.keys(value.numbers).length > 0) data.numbers = value.numbers;
  data.voice = value.voice;
  const constraints: Record<string, number> = {};
  if (value.constraints.monthly_budget_eur !== undefined) {
    constraints.monthly_budget_eur = value.constraints.monthly_budget_eur;
  }
  if (value.constraints.hours_per_week !== undefined) {
    constraints.hours_per_week = value.constraints.hours_per_week;
  }
  if (Object.keys(constraints).length > 0) data.constraints = constraints;
  if (value.tools.length > 0) data.tools = value.tools;
  return renderFrontmatter(data, value.notes);
}
