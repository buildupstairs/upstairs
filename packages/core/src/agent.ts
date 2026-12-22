import { z } from "zod";
import { fileSlug, isSlug, readDocument, splitKnown, withUnknown } from "./document.ts";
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

const Metric = z.object({ source: z.string().min(1), key: z.string().min(1) }).strict();
const Budget = z.object({ monthly_eur: z.number().nonnegative() }).strict();

const AgentFields = z
  .object({
    role: z.string().min(1),
    name: z.string().min(1),
    room: z.enum(ROOMS),
    goal: z.string().min(1),
    metric: Metric,
    budget: Budget,
    schedule: z.string().optional(),
    skills: z.array(z.string()).default([]),
    connections: z.array(z.string()).default([]),
  })
  .strict();

// The file's frontmatter: known fields strict, and since 0.1.2 a key this version does not know,
// in `metric` and `budget` too, is kept (parseAgent moves it to `unknown`).
const AgentFrontmatter = AgentFields.extend({
  metric: Metric.loose(),
  budget: Budget.loose(),
}).loose();

/** An agent as the database and the sync wire hold it: no unknown key. */
export const AgentSchema = AgentFields.extend({
  slug: z.string().refine(isSlug, "must be a slug like growth-seo"),
  job: z.string(),
});

/** An agent as this machine keeps it: the file's unknown keys beside the known fields. */
export const AgentFileSchema = AgentSchema.extend({
  unknown: z.record(z.string(), z.unknown()).optional(),
}).strict();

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
  /**
   * Keys this version does not know, as the file holds them (0.1.2): kept when the file is
   * written again, owned by the file, never sent to the database. An unknown key inside `metric`
   * or `budget` sits under that name here.
   */
  unknown?: Record<string, unknown>;
};

const KNOWN_KEYS = new Set(Object.keys(AgentFields.shape));
const KNOWN_PARTS = {
  metric: new Set(Object.keys(Metric.shape)),
  budget: new Set(Object.keys(Budget.shape)),
} as const;
const PARTS = ["metric", "budget"] as const;

/** The unknown keys of `metric` or `budget`, which are known names, so a record holds them. */
const partOf = (unknown: Agent["unknown"], part: (typeof PARTS)[number]) =>
  unknown?.[part] as Record<string, unknown> | undefined;

/** An agent without the keys only its file holds: what the database and the wire carry. */
export function wireAgent(agent: Agent): Agent {
  const { unknown: _unknown, ...rest } = agent;
  return rest;
}

/** The keys of an agent file this version does not know, like `tone` or `metric.window`. */
export function unknownAgentKeys(agent: Agent): string[] {
  const own = splitKnown(agent.unknown ?? {}, new Set(PARTS)).unknown;
  return [
    ...Object.keys(own),
    ...PARTS.flatMap((p) => Object.keys(partOf(agent.unknown, p) ?? {}).map((k) => `${p}.${k}`)),
  ];
}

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
    metric: { source: d.metric.source, key: d.metric.key },
    budget: { monthly_eur: d.budget.monthly_eur },
    skills: d.skills,
    connections: d.connections,
    job: doc.value.body,
  };
  if (d.schedule !== undefined) agent.schedule = d.schedule;
  const { unknown } = splitKnown(d, KNOWN_KEYS);
  for (const part of PARTS) {
    const inPart = splitKnown(d[part], KNOWN_PARTS[part]).unknown;
    if (Object.keys(inPart).length > 0) unknown[part] = inPart;
  }
  if (Object.keys(unknown).length > 0) agent.unknown = unknown;
  return ok(agent);
}

export function renderAgent(value: Agent): string {
  const data: Record<string, unknown> = {
    role: value.role,
    name: value.name,
    room: value.room,
    goal: value.goal,
    metric: withUnknown(
      { source: value.metric.source, key: value.metric.key },
      partOf(value.unknown, "metric"),
    ),
    budget: withUnknown({ monthly_eur: value.budget.monthly_eur }, partOf(value.unknown, "budget")),
  };
  if (value.schedule !== undefined) data.schedule = value.schedule;
  if (value.skills.length > 0) data.skills = value.skills;
  if (value.connections.length > 0) data.connections = value.connections;
  // Keys this version does not know stay, after the known ones (0.1.2).
  return renderFrontmatter(withUnknown(data, value.unknown), value.job);
}
