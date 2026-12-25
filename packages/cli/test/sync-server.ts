import { randomUUID } from "node:crypto";
import {
  decisionStatus,
  isOldReport,
  ROOM_LETTER,
  ROOMS,
  RecordChangeSchema,
  SyncPushSchema,
  SyncSettleSchema,
  SyncedStateSchema,
  stateRecords,
  type RecordChange,
  type Room,
  type SyncedState,
  type SyncRecord,
} from "@upstairs/core";

// A fake /api/sync for the CLI's tests (Task A5): the company's state in memory, a revision that
// every push raises, and the server's rules as far as the CLI meets them: a push on an old
// revision is stale_revision and writes nothing, a sync never removes the company or a plan, a
// card the files removed is dismissed, never deleted, and an import works once. The answers
// have the shape of the web app's sync route. /api/sync/settle takes SyncSettleSchema and
// answers with SyncSettleAnswerSchema or a code of SYNC_ERRORS (decision 795).

export const ORIGIN = "https://buildupstairs.com";
export const TOKEN = "dG9rZW4tZm9yLXRoZS11bml0LXRlc3Qtb25seS1ub3Q";
export const COMPANY = "ad516070-8e92-43a4-aebf-3a4b5c6d7e8f";

export type Seen = { method: string; url: string; body: unknown; authorization: string | null };

export type FakeSync = {
  fetch: typeof fetch;
  /** The device token this company answers to. */
  token: string;
  requests: Seen[];
  /** The pushes the server took, in order. */
  pushes: () => unknown[];
  state: () => SyncedState;
  revision: () => number;
  /** A change on the Desk's side: the server's state changes and its revision moves. */
  desk: (change: (state: SyncedState) => void) => void;
  /** Fails every request as a network error while true. */
  offline: { get: boolean; pull?: boolean; push?: boolean };
  /** The next pushes answer stale_revision (and the Desk moves on each time). */
  staleNext: (times: number) => void;
  /** The next request of the method answers this status, body and headers. */
  answerNext: (
    method: "GET" | "POST",
    status: number,
    body: unknown,
    headers?: Record<string, string>,
  ) => void;
  /** The next POST is applied, and then its answer never arrives (a timeout after the commit). */
  dropAnswerNext: () => void;
  /** The next POST is applied, and then the answer is 500 `failed` (a failure after the commit). */
  failAfterApplyNext: () => void;
  /** The next POST to /api/sync/undo answers this status and body, and changes nothing. */
  answerUndoNext: (status: number, body: unknown) => void;
  /** The next undo is applied, and then its answer never arrives (a timeout after the commit). */
  dropUndoAnswerNext: () => void;
  /** The next POST to /api/sync/settle answers this status and body, and changes nothing. */
  answerSettleNext: (status: number, body: unknown) => void;
  /** The next settle or its undo is applied, and then its answer never arrives. */
  dropSettleAnswerNext: () => void;
  /** The numbers of decisions the Desk settled, which its state no longer shows. */
  held: () => number[];
  /** The next GET's answer is the state of now, but arrives only once the returned release runs. */
  answerLateNext: () => () => void;
  /** How many answers wait for their release. */
  waiting: () => number;
  /** Holds the next request of the method, once seen, until the returned release runs. */
  holdNext: (method: "GET" | "POST") => () => void;
};

const empty = (): SyncedState => ({
  agents: [],
  memory: [],
  decisions: [],
  parked: [],
  desk: [],
  runs: [],
});

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

/** The state the records make, in the order the database reads it back. */
function fromRecords(records: SyncRecord[], before: SyncedState): SyncedState {
  const out = empty();
  let week = "";
  for (const r of records)
    if (r.kind === "plan" && r.value.week_start > week) week = r.value.week_start;
  const oldCards = new Set(before.desk.map((c) => c.code));
  const newCards: SyncedState["desk"] = [];
  for (const r of records) {
    switch (r.kind) {
      case "company":
        out.company = r.value;
        break;
      case "plan":
        if (r.value.week_start === week) out.plan = { ...r.value, items: out.plan?.items ?? [] };
        break;
      case "plan_item":
        break;
      case "agent":
        out.agents.push(r.value);
        break;
      case "memory":
        out.memory.push(r.value);
        break;
      case "decision":
        out.decisions.push(r.value);
        break;
      case "idea":
        out.parked.push(r.value);
        break;
      case "card":
        if (oldCards.has(r.value.code)) out.desk.push(r.value);
        else newCards.push(r.value);
        break;
      case "run":
        out.runs.push(r.value);
        break;
    }
  }
  if (out.plan) {
    const plan = out.plan;
    plan.items = records.flatMap((r) =>
      r.kind === "plan_item" && r.week_start === week ? [r.value] : [],
    );
  }
  out.desk = [...newCards, ...out.desk];
  out.agents.sort((a, b) => (a.slug < b.slug ? -1 : 1));
  out.memory.sort((a, b) => (a.slug < b.slug ? -1 : 1));
  return out;
}

/** The changes applied as the database applies them. */
function applied(
  state: SyncedState,
  changes: RecordChange[],
  weekRecords: SyncRecord[],
): SyncedState {
  const map = new Map<string, SyncRecord>();
  for (const r of [...weekRecords, ...stateRecords(state)]) map.set(r.key, r);
  for (const change of changes) {
    if (change.after) {
      map.set(change.key, change.after);
      continue;
    }
    const old = map.get(change.key);
    if (old === undefined) throw new Error(`record_missing ${change.key}`);
    if (old.kind === "company" || old.kind === "plan") throw new Error("bad_change");
    if (old.kind === "card") {
      if (old.value.status === "open")
        map.set(change.key, { ...old, value: { ...old.value, status: "dismissed" } });
      continue;
    }
    map.delete(change.key);
  }
  return fromRecords([...map.values()], state);
}

export function fakeSync(
  start: SyncedState = empty(),
  opts: { revision?: number; company?: string; token?: string; today?: string } = {},
): FakeSync {
  let state = structuredClone(start);
  // Older weeks' records stay in the database; the fake keeps them beside the state.
  let history: SyncRecord[] = [];
  let revision = opts.revision ?? 0;
  const requests: Seen[] = [];
  const pushes: unknown[] = [];
  const offline = { get: false } as FakeSync["offline"];
  let stale = 0;
  type Queued = [number, unknown, Record<string, string>];
  const next: { GET: Queued[]; POST: Queued[] } = { GET: [], POST: [] };
  const holds: { GET: Promise<void>[]; POST: Promise<void>[] } = { GET: [], POST: [] };

  const nextSeq = (): Partial<Record<Room, number>> => {
    const out: Partial<Record<Room, number>> = {};
    for (const room of ROOMS) {
      const numbers = state.desk
        .filter((c) => c.code.startsWith(ROOM_LETTER[room]))
        .map((c) => Number(c.code.slice(1)));
      out[room] = Math.max(0, ...numbers) + 1;
    }
    return out;
  };

  const desk = (change: (s: SyncedState) => void): void => {
    const before = state.plan;
    change(state);
    if (before && state.plan && before.week_start !== state.plan.week_start) {
      history = [
        ...history,
        ...stateRecords({ ...empty(), plan: before }).filter((r) => r.kind !== "company"),
      ];
    }
    state = SyncedStateSchema.parse(JSON.parse(JSON.stringify(state)));
    revision += 1;
  };

  const undoNext: [number, unknown][] = [];
  let dropUndoAnswers = 0;

  /** The route's answer: the card's latest choice goes, and the card is open again. */
  const undo = (body: unknown): Response => {
    const queued = undoNext.shift();
    if (queued) return json(...queued);
    const code = (body as { code?: string } | undefined)?.code ?? "";
    const card = state.desk.find((c) => c.code === code);
    if (card === undefined) return json(404, { error: "card_not_found" });
    // The choice by its source, as the database does, not whichever decision came last.
    const decision = state.decisions.findLast((d) => d.source === `upstairs desk ${code}`);
    if (card.status !== "done" || decision === undefined) {
      return json(409, { error: "not_undoable" });
    }
    desk((s) => {
      s.decisions = s.decisions.filter((d) => d.id !== decision.id);
      s.desk = s.desk.map((c) => (c.code === code ? { ...c, status: "open" } : c));
    });
    if (dropUndoAnswers > 0) {
      dropUndoAnswers -= 1;
      throw new TypeError("fetch failed");
    }
    return json(200, { decision: Number(decision.id.slice(1)) });
  };

  const settleNext: [number, unknown][] = [];
  let dropSettleAnswers = 0;
  let held: number[] = [];
  type Settled = { before: SyncedState["decisions"]; number: number; undone: boolean };
  const events = new Map<string, Settled>();
  const numberOf = (id: string): number => Number(id.slice(1));

  /** The yes or no to a reported decision, and its undo, as the database's functions do them. */
  const settle = (body: unknown): Response => {
    const queued = settleNext.shift();
    if (queued) return json(...queued);
    const read = SyncSettleSchema.safeParse(body);
    if (!read.success) return json(400, { error: "bad_request" });
    const sent = read.data;
    let answer: { event: string; decision?: number };
    if (sent.op === "undo") {
      const event = events.get(sent.event);
      if (event === undefined || event.undone) return json(409, { error: "not_undoable" });
      event.undone = true;
      held = held.filter((n) => n !== event.number);
      desk((s) => {
        s.decisions = event.before;
      });
      answer = { event: sent.event, decision: event.number };
    } else {
      const now = state.decisions.find((d) => numberOf(d.id) === sent.decision);
      if (now === undefined) return json(404, { error: "decision_not_found" });
      if (now.text !== sent.text) return json(409, { error: "decision_changed" });
      if (decisionStatus(now) !== "reported") return json(409, { error: "not_reported" });
      const event = randomUUID();
      events.set(event, {
        before: structuredClone(state.decisions),
        number: sent.decision,
        undone: false,
      });
      answer = { event };
      if (sent.op === "confirm" && isOldReport(now)) {
        desk((s) => {
          s.decisions = s.decisions.map((d) =>
            d.id === now.id ? { ...d, confirmed: "founder" } : d,
          );
        });
        answer.decision = sent.decision;
      } else {
        const next = Math.max(...held, ...state.decisions.map((d) => numberOf(d.id))) + 1;
        held.push(sent.decision);
        desk((s) => {
          s.decisions = s.decisions.filter((d) => d.id !== now.id);
          if (sent.op === "discard") return;
          s.decisions.push({
            id: `D${next}`,
            date: opts.today ?? "2027-01-06",
            origin: "founder",
            source: `upstairs desk ${now.id}`,
            text: now.text,
          });
        });
        if (sent.op === "confirm") answer.decision = next;
      }
    }
    if (dropSettleAnswers > 0) {
      dropSettleAnswers -= 1;
      throw new TypeError("fetch failed");
    }
    return json(200, answer);
  };

  const lates: Promise<void>[] = [];
  let waiting = 0;
  let dropAnswers = 0;
  let failAfterApply = 0;

  const answer: typeof globalThis.fetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    const text = typeof init?.body === "string" ? init.body : null;
    const body: unknown = text === null ? undefined : JSON.parse(text);
    requests.push({ method, url, body, authorization: headers.get("authorization") });
    const hold = method === "GET" || method === "POST" ? holds[method].shift() : undefined;
    if (hold) await hold;
    if (offline.get || (method === "GET" && offline.pull) || (method === "POST" && offline.push)) {
      throw new TypeError("fetch failed");
    }
    if (!["", "/undo", "/settle"].some((path) => url === `${ORIGIN}/api/sync${path}`)) {
      throw new Error(`unexpected request ${method} ${url}`);
    }
    if (headers.get("authorization") !== `Bearer ${opts.token ?? TOKEN}`)
      return json(401, { error: "unauthorized" });
    if (url === `${ORIGIN}/api/sync/undo`) return undo(body);
    if (url === `${ORIGIN}/api/sync/settle`) return settle(body);
    const queued = (method === "GET" ? next.GET : next.POST).shift();
    if (queued) return json(...queued);
    if (method === "GET") {
      return json(200, {
        company_id: opts.company ?? COMPANY,
        revision,
        state,
        revisions: {},
        held: { decisions: held, nextSeq: nextSeq() },
      });
    }
    const push = SyncPushSchema.parse(body);
    if (stale > 0) {
      stale -= 1;
      // Someone on the Desk wrote meanwhile.
      revision += 1;
      return json(409, { error: "stale_revision" });
    }
    if (push.op === "import") {
      if (state.company !== undefined || stateRecords(state).length > 0) {
        return json(409, { error: "already_imported" });
      }
      state = push.state;
      revision += 1;
      pushes.push(push);
      return json(200, { revision });
    }
    if (push.revision !== revision) return json(409, { error: "stale_revision" });
    const changes = push.changes.map((c) => RecordChangeSchema.parse(c));
    const before = state.plan;
    state = applied(state, changes, history);
    if (before && state.plan && before.week_start !== state.plan.week_start) {
      history = [...history, ...stateRecords({ ...empty(), plan: before })];
    }
    revision += 1;
    pushes.push(push);
    return json(200, { revision });
  };

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const response = await answer(input, init);
    const late = (init?.method ?? "GET") === "GET" ? lates.shift() : undefined;
    if (late !== undefined) {
      waiting += 1;
      await late;
      waiting -= 1;
    }
    if ((init?.method ?? "GET") === "POST" && dropAnswers > 0) {
      dropAnswers -= 1;
      throw new TypeError("fetch failed");
    }
    if ((init?.method ?? "GET") === "POST" && failAfterApply > 0 && response.status === 200) {
      failAfterApply -= 1;
      return json(500, { error: "failed" });
    }
    return response;
  };

  return {
    fetch,
    token: opts.token ?? TOKEN,
    dropAnswerNext: () => {
      dropAnswers += 1;
    },
    failAfterApplyNext: () => {
      failAfterApply += 1;
    },
    requests,
    pushes: () => pushes,
    state: () => structuredClone(state),
    revision: () => revision,
    desk,
    offline,
    staleNext: (times) => {
      stale = times;
    },
    answerNext: (method, status, body, headers = {}) => {
      next[method].push([status, body, headers]);
    },
    dropUndoAnswerNext: () => {
      dropUndoAnswers += 1;
    },
    answerUndoNext: (status, body) => {
      undoNext.push([status, body]);
    },
    answerSettleNext: (status, body) => {
      settleNext.push([status, body]);
    },
    dropSettleAnswerNext: () => {
      dropSettleAnswers += 1;
    },
    held: () => [...held],
    waiting: () => waiting,
    answerLateNext: () => {
      let release = (): void => undefined;
      lates.push(
        new Promise<void>((resolve) => {
          release = resolve;
        }),
      );
      return () => release();
    },
    holdNext: (method) => {
      let release = (): void => undefined;
      holds[method].push(
        new Promise<void>((resolve) => {
          release = resolve;
        }),
      );
      return () => release();
    },
  };
}
