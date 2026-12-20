// The code a write gets once a company's Pro or trial has ended (decision 398: writes stop,
// reads stay for 90 days). Neutral until P12 returns it: no MCP message carries it, act_on_card
// does not raise it, and no tool text names it (ruling R1 of P7b). The web app, the sync route
// and the MCP endpoint will answer with this one code, so the CLI and the tools can tell it
// from every other refusal.
export const PLAN_ENDED = "plan_ended" as const;
export type PlanEnded = typeof PLAN_ENDED;
