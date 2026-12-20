import { z } from "zod";
import { fileSlug, isSlug, readDocument } from "./document.ts";
import { renderFrontmatter } from "./frontmatter.ts";
import { fail, ok, type Result } from "./result.ts";

export { isSlug } from "./document.ts";

export const ROOMS = ["product", "growth", "revenue", "company"] as const;
export type Room = (typeof ROOMS)[number];
export const ROOM_LETTER: Record<Room, "P" | "G" | "R" | "C"> = {
  product: "P",
  growth: "G",
  revenue: "R",
  company: "C",
};

const AgentFrontmatter = z
  .object({
    role: z.string().min(1),
    name: z.string().min(1),
    room: z.enum(ROOMS),
    goal: z.string().min(1),
    metric: z.object({ source: z.string().min(1), key: z.string().min(1) }).strict(),
    budget: z.object({ monthly_eur: z.number().nonnegative() }).strict(),
    schedule: z.string().optional(),
    skills: z.array(z.string()).default([]),
    connections: z.array(z.string()).default([]),
  })
  .strict();

export const AgentSchema = AgentFrontmatter.extend({
  slug: z.string().refine(isSlug, "must be a slug like growth-seo"),
  job: z.string(),
});

export type Agent = {
  slug: string;
  role: string;
  name: string;
  room: Room;
  goal: string;
  metric: { source: string; key: string };
  budget: { monthly_eur: number };
  schedule?: string;
  skills: string[];
  connections: string[];
  job: string;
};

export function parseAgent(text: string, path: string): Result<Agent> {
  const slug = fileSlug(path);
  if (!isSlug(slug)) return fail(path, "file name must be a slug like growth-seo");
  const doc = readDocument(text, path, AgentFrontmatter);
  if (!doc.ok) return doc;
  const d = doc.value.data;
  const agent: Agent = {
    slug,
    role: d.role,
    name: d.name,
    room: d.room,
    goal: d.goal,
    metric: d.metric,
    budget: d.budget,
    skills: d.skills,
    connections: d.connections,
    job: doc.value.body,
  };
  if (d.schedule !== undefined) agent.schedule = d.schedule;
  return ok(agent);
}

export function renderAgent(value: Agent): string {
  const data: Record<string, unknown> = {
    role: value.role,
    name: value.name,
    room: value.room,
    goal: value.goal,
    metric: { source: value.metric.source, key: value.metric.key },
    budget: { monthly_eur: value.budget.monthly_eur },
  };
  if (value.schedule !== undefined) data.schedule = value.schedule;
  if (value.skills.length > 0) data.skills = value.skills;
  if (value.connections.length > 0) data.connections = value.connections;
  return renderFrontmatter(data, value.job);
}
