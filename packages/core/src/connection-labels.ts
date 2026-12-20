// One labelled connection URL per tool (decision 760 (4), plan 2026-12-19-760-4-labelled-urls.md).
// The five labels the founder approved, in the Connections page's order. create_connection_token
// takes these only, and replaces the live URL of the same label; a URL whose label is none of
// them (such as "remote assistant" from before) counts as Other, there and here.

export const CONNECTION_LABELS = ["Claude", "Claude Code", "Codex", "ChatGPT", "Other"] as const;

export type ConnectionLabel = (typeof CONNECTION_LABELS)[number];

/** True for one of the five labels, exactly. */
export function isConnectionLabel(value: unknown): value is ConnectionLabel {
  return typeof value === "string" && (CONNECTION_LABELS as readonly string[]).includes(value);
}

/** The tool a token's label stands for: itself when it is one of the five, otherwise Other. */
export function connectionLabelOf(label: string | null | undefined): ConnectionLabel {
  return isConnectionLabel(label) ? label : "Other";
}
