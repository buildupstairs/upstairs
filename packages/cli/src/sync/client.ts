import {
  SyncErrorSchema,
  SyncPullSchema,
  SyncPushAnswerSchema,
  SyncSettleAnswerSchema,
  SyncUndoAnswerSchema,
  type RecordChange,
  type SyncedState,
  type SyncPull,
  type SyncSettle,
  type SyncSettleAnswer,
  type SyncTool,
  SYNC_TOOL_HEADER,
} from "@upstairs/core";
import type { Io } from "../io.ts";
import { UpdateRequired, VERSION_HEADERS } from "../version.ts";

// The CLI's half of /api/sync (Task A5, call 350): GET the company's state, POST the file side's
// changes on the revision they rest on, or the upgrade import. The token goes in the
// Authorization header, never in a URL; no credentials, no redirects, 10 seconds per request.
// Every answer is checked with core's wire schemas before the CLI uses it. With login's own
// requests and init --from's, this file holds the CLI's only network calls (call 145).

export const SYNC_TIMEOUT_MS = 10_000;

/** What a request came to: its data, or why not. */
export type Reply<T> =
  | { ok: true; data: T }
  | { ok: false; kind: "offline" }
  | { ok: false; kind: "bad_answer" }
  | { ok: false; kind: "status"; status: number }
  | {
      ok: false;
      kind: "refused";
      error: string;
      detail?: string | undefined;
      /** The answer's `retry-after` in seconds, when it names a number. */
      retryAfter?: number | undefined;
    };

type Raw =
  { ok: true; status: number; body: unknown; retryAfter: number | undefined } | { ok: false };

/**
 * `io` whose requests name the AI tool `upstairs mcp` serves, beside the version header (row 12).
 * Without a tool, `io` itself.
 */
export function namingTool(io: Io, tool: SyncTool | undefined): Io {
  if (tool === undefined) return io;
  return {
    ...io,
    fetch: (input, init) =>
      io.fetch(input, {
        ...init,
        headers: { ...(init?.headers as Record<string, string>), [SYNC_TOOL_HEADER]: tool },
      }),
  };
}

/** `retry-after` as whole seconds; a date or anything else is no number. */
function retryAfterOf(value: string | null): number | undefined {
  if (value === null || !/^\d{1,6}$/.test(value.trim())) return undefined;
  return Number(value.trim());
}

async function request(
  io: Io,
  origin: string,
  token: string,
  init: { method: "GET" } | { method: "POST"; body: unknown },
  path = "/api/sync",
): Promise<Raw> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SYNC_TIMEOUT_MS);
  let tooOld = false;
  try {
    const response = await io.fetch(`${origin}${path}`, {
      method: init.method,
      credentials: "omit",
      redirect: "error",
      headers: {
        ...VERSION_HEADERS,
        authorization: `Bearer ${token}`,
        accept: "application/json",
        ...(init.method === "POST" ? { "content-type": "application/json" } : {}),
      },
      ...(init.method === "POST" ? { body: JSON.stringify(init.body) } : {}),
      signal: controller.signal,
    });
    if (response.status === 426) {
      await response.body?.cancel().catch(() => undefined);
      tooOld = true;
      return { ok: false };
    }
    const text = await response.text();
    let body: unknown;
    try {
      body = text === "" ? undefined : JSON.parse(text);
    } catch {
      body = undefined;
    }
    return {
      ok: true,
      status: response.status,
      body,
      retryAfter: retryAfterOf(response.headers.get("retry-after")),
    };
  } catch {
    return { ok: false };
  } finally {
    clearTimeout(timer);
    if (tooOld) throw new UpdateRequired();
  }
}

function reply<T>(raw: Raw, read: (body: unknown) => T | undefined): Reply<T> {
  if (!raw.ok) return { ok: false, kind: "offline" };
  if (raw.status === 200) {
    const data = read(raw.body);
    return data === undefined ? { ok: false, kind: "bad_answer" } : { ok: true, data };
  }
  const refusal = SyncErrorSchema.safeParse(raw.body);
  if (refusal.success) {
    return {
      ok: false,
      kind: "refused",
      error: refusal.data.error,
      detail: refusal.data.detail,
      retryAfter: raw.retryAfter,
    };
  }
  return { ok: false, kind: "status", status: raw.status };
}

/** GET /api/sync: the company's state, its revisions and the numbers it holds. */
export async function pullState(io: Io, origin: string, token: string): Promise<Reply<SyncPull>> {
  const raw = await request(io, origin, token, { method: "GET" });
  return reply(raw, (body) => {
    const read = SyncPullSchema.safeParse(body);
    return read.success ? read.data : undefined;
  });
}

function revisionOf(body: unknown): number | undefined {
  const read = SyncPushAnswerSchema.safeParse(body);
  return read.success ? read.data.revision : undefined;
}

/** POST the file side's changes on `revision`; the answer is the company's new revision. */
export async function pushChanges(
  io: Io,
  origin: string,
  token: string,
  revision: number,
  changes: RecordChange[],
): Promise<Reply<number>> {
  const raw = await request(io, origin, token, {
    method: "POST",
    body: { op: "sync", revision, changes },
  });
  return reply(raw, revisionOf);
}

/** POST the upgrade import of the whole state; the answer is the company's revision after it. */
export async function pushImport(
  io: Io,
  origin: string,
  token: string,
  state: SyncedState,
): Promise<Reply<number>> {
  const raw = await request(io, origin, token, { method: "POST", body: { op: "import", state } });
  return reply(raw, revisionOf);
}

/**
 * POST /api/sync/undo (decision 430): takes back the choice on card `code` that reached the Desk.
 * The answer is the number of the decision taken back; a refusal names its code (`not_latest`,
 * `not_undoable`, `undo_expired`, `card_not_found`).
 */
export async function undoChoice(
  io: Io,
  origin: string,
  token: string,
  code: string,
): Promise<Reply<number>> {
  const raw = await request(
    io,
    origin,
    token,
    { method: "POST", body: { code } },
    "/api/sync/undo",
  );
  return reply(raw, (body) => {
    const read = SyncUndoAnswerSchema.safeParse(body);
    return read.success ? read.data.decision : undefined;
  });
}

/**
 * POST /api/sync/settle (decision 795): the founder's yes or no to a reported decision, or its
 * undo by the event the answer named. A refusal names its code (`decision_not_found`,
 * `decision_changed`, `not_reported`, `not_undoable`, `undo_expired`).
 */
export async function settleDecision(
  io: Io,
  origin: string,
  token: string,
  body: SyncSettle,
): Promise<Reply<SyncSettleAnswer>> {
  const raw = await request(io, origin, token, { method: "POST", body }, "/api/sync/settle");
  return reply(raw, (answer) => {
    const read = SyncSettleAnswerSchema.safeParse(answer);
    return read.success ? read.data : undefined;
  });
}
