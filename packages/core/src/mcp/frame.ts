import type { z } from "zod";
import { FOLDER, MISSING_FILE } from "../folder.ts";
import type { Issue } from "../result.ts";
import {
  BROKEN_FILE_FIX,
  BUSY_FIX,
  BUSY_MESSAGE,
  CARD_NOT_FOUND_FIX,
  DESK_FULL_FIX,
  ERROR_FIX,
  ERROR_MESSAGE,
  fill,
  INPUT_FIX,
  INPUT_MISSING_MESSAGE,
  INPUT_PROBLEM_MESSAGE,
  INPUT_WHOLE,
  INPUT_WHOLE_FIX,
  NOT_SET_UP_FIX,
  NOT_SET_UP_MESSAGE,
  RUN_NOT_FOUND_FIX,
} from "./messages.ts";
import { brokenFile, StoreError, type CompanyState, type CompanyStore } from "./store.ts";

// The frame every tool runs in: input checked with zod, the company loaded
// from the connection's store, at most one change, and every outcome a result
// the assistant can act on, with a short `message` or an error with a `fix`.

/** The ten tools, as the server lists them (spec 6.6). */
export type ToolName =
  | "get_company_context"
  | "search_memory"
  | "get_agent_brief"
  | "get_card"
  | "check_plan"
  | "park_idea"
  | "capture"
  | "send_upstairs"
  | "report_result"
  | "log_run";

export type ErrorCode =
  "invalid_input" | "not_found" | "desk_full" | "not_set_up" | "broken_file" | "busy" | "error";

/** What a call gives back. `body` is `{ message, ... }` or `{ error: { code, message, fix } }`. */
export type ToolResult = { status: "ok" | ErrorCode; body: Record<string, unknown> };

/** What a tool may use besides its input. The company comes from the connection, never from tool input. */
export type ToolContext = {
  /** The company of this connection: the folder the server serves, or the company of the token. */
  store: CompanyStore;
  /** Today in the founder's calendar, such as `2026-11-11`. */
  today(): string;
  /** The Monday of the founder's current week, such as `2026-11-09`. */
  thisWeek(): string;
  /**
   * Who writes. `client` is the name a client on the 2026-07-28 protocol gives in the request's
   * envelope (decision 217), untrusted and uncleaned; without one, the client's name from the
   * handshake locally, the token's label remotely. Tools call it without an argument: the
   * server passes the request's name in (register.ts).
   */
  source(client?: string): string;
  /** Called once per call with the tool, its status and its duration, never with content. */
  onCall?(entry: { tool: ToolName; status: string; ms: number }): void;
  /**
   * Where an unexpected error goes instead of stderr: a failed call, a failed review of the
   * parked ideas, a failed `onCall`. The error can hold tool input or a file's content, so a
   * server that keeps logs keeps only what it chooses of it (decision 220).
   */
  onError?(entry: { tool: ToolName; error: unknown }): void;
  /**
   * Brings the state up to date before a read tool loads it, as far as the host can in a short
   * wait (`upstairs mcp` syncs with the Desk). It answers undefined when the state is current,
   * else when it last was; the tool's answer then carries that as `desk_sync`, so an assistant
   * never takes an old plan for the current one. Without it, a read tool just loads.
   */
  refresh?(): Promise<{ last_synced: string | null } | undefined>;
  /**
   * The brief an agent's run reads, by sections (rc Task 11, decision 743 item 6), which
   * get_agent_brief adds to its output. The host builds it: the CLI from the folder's state,
   * the live endpoint from the database as a cloud run's start does. Without it, or when it
   * answers null, the output has no brief, as before; a cloud run's own connection has none, since
   * the run reads brief.md.
   */
  brief?(input: {
    state: CompanyState;
    agent: string;
    today: string;
  }): Promise<AgentBriefSections | null>;
};

/** An agent's brief by sections, in the builder's order, with its hash and the sections it cut. */
export type AgentBriefSections = {
  hash: string;
  cut: string[];
  sections: { title: string; text: string }[];
};

/** A refusal the assistant can act on. `fix` says what to do next. */
export class ToolFailure extends Error {
  readonly code: ErrorCode;
  readonly fix: string;

  constructor(code: ErrorCode, message: string, fix: string) {
    super(message);
    this.name = "ToolFailure";
    this.code = code;
    this.fix = fix;
  }
}

/** A file a tool reads. Every tool needs `company` and `plan`, listed or not. */
export type Need = "company" | "plan" | "decisions" | "parked" | "desk" | "runs";

/** The state a tool runs on: the company, the plan and every file it needs have loaded. */
export type ReadyState<N extends Need = never> = CompanyState & {
  [K in "company" | "plan" | N]: NonNullable<CompanyState[K]>;
};

export type ToolOutput = { message: string } & Record<string, unknown>;

export type Tool = {
  name: ToolName;
  readOnly: boolean;
  input: z.ZodType;
  /** How to repair a field, by its name. */
  fixes: Record<string, string>;
  call(raw: unknown, ctx: ToolContext): Promise<ToolResult>;
};

export type ToolDefinition<S extends z.ZodType, N extends Need> = {
  name: ToolName;
  readOnly: boolean;
  input: S;
  /** The files the tool reads besides company.md and plan.md. */
  needs: readonly N[];
  /** How to repair a field, by its name. A field without an entry gets INPUT_FIX. */
  fixes?: Record<string, string>;
  /**
   * The tool's work on the checked input and the loaded state. A write tool
   * calls `apply` as the last step that can fail, so a failure never follows
   * a change that already landed. `issues` are the problems of the same load:
   * a broken agent or memory file is left out of the state and named only
   * there, so a tool that finds nothing checks them before it says not_found.
   */
  run(
    input: z.output<S>,
    ctx: ToolContext,
    state: ReadyState<N>,
    issues: readonly Issue[],
  ): Promise<ToolOutput>;
};

const FILES: Readonly<Record<Need, string>> = {
  company: "company.md",
  plan: "plan.md",
  decisions: "decisions.md",
  parked: "parked.md",
  desk: "desk.md",
  runs: "runs.md",
};
const ORDER: readonly Need[] = ["company", "plan", "decisions", "parked", "desk", "runs"];
const SET_UP: ReadonlySet<Need> = new Set(["company", "plan"]);
const RUNS_PATH = `${FOLDER}/${FILES.runs}`;

/** Assistants often send null for a field they leave out (decision 82). */
function withoutNulls(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutNulls);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, entry]) => entry !== null)
        .map(([key, entry]) => [key, withoutNulls(entry)]),
    );
  }
  return value;
}

/** The value the assistant sent at an issue's path, undefined when it sent none. */
function valueAt(input: unknown, path: readonly PropertyKey[]): unknown {
  let value = input;
  for (const part of path) {
    if (value === null || typeof value !== "object" || !Object.hasOwn(value, part)) {
      return undefined;
    }
    value = (value as Record<PropertyKey, unknown>)[part];
  }
  return value;
}

/** `options[1].label` */
function pathText(path: readonly PropertyKey[]): string {
  return path.reduce<string>((joined, part) => {
    if (typeof part === "number") return `${joined}[${part}]`;
    return joined === "" ? String(part) : `${joined}.${String(part)}`;
  }, "");
}

function failure(code: ErrorCode, message: string, fix: string): ToolResult {
  return { status: code, body: { error: { code, message, fix } } };
}

/** The first issue of the input, as the V1 frame names it. */
function inputError(
  tool: ToolName,
  sent: unknown,
  issue: z.core.$ZodIssue,
  fixes: Readonly<Record<string, string>>,
): ToolResult {
  const path = pathText(issue.path);
  const field = issue.path.filter((part) => typeof part === "string").join(".");
  const custom = issue.code === "custom" ? issue.params : undefined;
  const missing = path !== "" && valueAt(sent, issue.path) === undefined;
  const own = (key: string): string | undefined =>
    Object.hasOwn(fixes, key) ? fixes[key] : undefined;

  let message = fill(INPUT_PROBLEM_MESSAGE, {
    path: path === "" ? INPUT_WHOLE : path,
    "zod message": issue.message,
  });
  if (custom) message = issue.message;
  else if (missing) message = fill(INPUT_MISSING_MESSAGE, { path });

  const fix =
    (typeof custom?.fix === "string" ? custom.fix : undefined) ??
    own(field) ??
    own(String(issue.path[0] ?? "")) ??
    fill(INPUT_FIX, { path: path === "" ? INPUT_WHOLE_FIX : path, tool });
  return failure("invalid_input", message, fix);
}

/**
 * Why the tool cannot run on this state, or undefined when it can. A missing
 * company or plan means the project was never set up; any other file the tool
 * needs that did not load is broken. Only the files the tool needs count.
 */
function blocked(
  state: CompanyState,
  issues: readonly Issue[],
  needs: readonly Need[],
): Error | undefined {
  for (const need of ORDER) {
    if (!SET_UP.has(need) && !needs.includes(need)) continue;
    if (state[need] !== undefined) continue;
    const path = `${FOLDER}/${FILES[need]}`;
    const problems = issues.filter((i) => i.path === path && i.message !== MISSING_FILE);
    if (problems.length === 0 && SET_UP.has(need)) {
      return new ToolFailure("not_set_up", NOT_SET_UP_MESSAGE, NOT_SET_UP_FIX);
    }
    return brokenFile(path, problems);
  }
  return undefined;
}

/**
 * The store a tool runs with: a read tool never writes (call 198), and a
 * write tool makes at most one change per call. No tool reviews the parked
 * ideas; the frame does that before a write tool runs. Breaking any of these
 * is a bug in the tool, so it surfaces as the general error.
 */
function guarded(store: CompanyStore, tool: ToolName, readOnly: boolean): CompanyStore {
  let changes = 0;
  return {
    load: () => store.load(),
    apply: async (change) => {
      if (readOnly) throw new Error(`${tool} is a read tool and may not write`);
      changes += 1;
      if (changes > 1) throw new Error(`${tool} may make only one change per call`);
      return store.apply(change);
    },
    reviewParked: async () => {
      throw new Error(`${tool} may not review the parked ideas; the frame does`);
    },
  };
}

/**
 * Puts the weekly review card on the desk when one is due (weekly-review.ts),
 * before a write tool loads the company, so the tool sees the card. The card
 * is Upstairs' own change, not the tool's. A failed review never fails the
 * call: its error goes to stderr only, and the next write call tries again.
 */
async function reviewParked(tool: ToolName, ctx: ToolContext): Promise<void> {
  try {
    await ctx.store.reviewParked(ctx.today());
  } catch (error) {
    report(ctx, tool, error, `[upstairs] ${tool}: could not review the parked ideas:`);
  }
}

/** `refresh`, when the host has one. A failed refresh never fails the call. */
async function refreshed(
  tool: ToolName,
  ctx: ToolContext,
): Promise<{ last_synced: string | null } | undefined> {
  try {
    return await ctx.refresh?.();
  } catch (error) {
    report(ctx, tool, error, `[upstairs] ${tool}: could not refresh the state:`);
    return { last_synced: null };
  }
}

/**
 * An unexpected error: to the context's `onError` when it has one, else to
 * stderr after `line`. A failing `onError` is dropped, so it never fails a call.
 */
export function report(ctx: ToolContext, tool: ToolName, error: unknown, line: string): void {
  if (ctx.onError === undefined) {
    console.error(line, error);
    return;
  }
  try {
    ctx.onError({ tool, error });
  } catch {
    // Nowhere left to say it; the call's own result stands.
  }
}

/** A store refusal as a result. Its messages come from messages.ts and name no absolute path. */
function fromStore(error: StoreError): ToolResult {
  switch (error.code) {
    case "broken_file":
      return failure(
        "broken_file",
        error.message,
        fill(BROKEN_FILE_FIX, { path: error.path ?? `${FOLDER}/` }),
      );
    case "busy":
      return failure("busy", BUSY_MESSAGE, BUSY_FIX);
    case "desk_full":
      // The store's own count, for a card that came in while the tool checked the room.
      return failure("desk_full", error.message, DESK_FULL_FIX);
    case "not_found":
      // The store refuses not_found only for a card or a run.
      return failure(
        "not_found",
        error.message,
        error.path === RUNS_PATH ? RUN_NOT_FOUND_FIX : CARD_NOT_FOUND_FIX,
      );
  }
}

/**
 * Any failure as a result. An error the frame does not know goes to stderr
 * and reaches the assistant only as the general error: its message can hold
 * an absolute path or a value the file would not take.
 */
function fromError(tool: ToolName, error: unknown, ctx: ToolContext): ToolResult {
  if (error instanceof ToolFailure) return failure(error.code, error.message, error.fix);
  if (error instanceof StoreError) return fromStore(error);
  report(ctx, tool, error, `[upstairs] ${tool} failed:`);
  return failure("error", ERROR_MESSAGE, ERROR_FIX);
}

/**
 * Builds a tool. Each call drops nulls, checks the input (the first issue
 * names its field), puts the weekly review card on the desk when one is due
 * (only for a write tool), refreshes the state (only for a read tool), loads the company, refuses when a file it needs is
 * missing or broken, runs the tool with at most one change (none for a read
 * tool), maps every outcome to a result and reports the call once to `onCall`.
 */
export function defineTool<S extends z.ZodType, N extends Need = never>(
  definition: ToolDefinition<S, N>,
): Tool {
  const { name, readOnly, input, needs, fixes = {}, run } = definition;

  async function respond(raw: unknown, ctx: ToolContext): Promise<ToolResult> {
    try {
      const sent = withoutNulls(raw ?? {});
      const parsed = input.safeParse(sent);
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        if (!issue) throw new Error("zod reported no issue");
        return inputError(name, sent, issue, fixes);
      }
      // A read tool never writes, not even the review card (call 198).
      if (!readOnly) await reviewParked(name, ctx);
      const old = readOnly ? await refreshed(name, ctx) : undefined;
      const { state, issues } = await ctx.store.load();
      const refusal = blocked(state, issues, needs);
      if (refusal) return fromError(name, refusal, ctx);
      const store = guarded(ctx.store, name, readOnly);
      // blocked() found every key that ReadyState<N> promises.
      const body = await run(parsed.data, { ...ctx, store }, state as ReadyState<N>, issues);
      return {
        status: "ok",
        body: old === undefined ? body : { ...body, desk_sync: { current: false, ...old } },
      };
    } catch (error) {
      return fromError(name, error, ctx);
    }
  }

  return {
    name,
    readOnly,
    input,
    fixes,
    async call(raw, ctx) {
      const started = Date.now();
      const result = await respond(raw, ctx);
      try {
        ctx.onCall?.({ tool: name, status: result.status, ms: Date.now() - started });
      } catch (error) {
        // A lost report must not turn a finished call into a failure.
        report(ctx, name, error, `[upstairs] ${name}: could not report the call:`);
      }
      return result;
    },
  };
}
