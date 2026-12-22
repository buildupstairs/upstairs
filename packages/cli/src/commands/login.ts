import { hostname } from "node:os";
import { resolve } from "node:path";
import { z } from "zod";
import { copy } from "../copy.ts";
import {
  credentialsPath,
  readCredentials,
  saveCredential,
  serverOrigin,
  signIns,
  type CredentialsRead,
} from "../credentials.ts";
import type { Io } from "../io.ts";
import { findRoot } from "../root.ts";
import { folderOwner, ownSignIn } from "../sync/bound.ts";
import { UpdateRequired, VERSION_HEADERS } from "../version.ts";
import { printable } from "../zip.ts";

// `npx upstairs login` (call 348): RFC 8628's device flow. The CLI asks <origin>/api/cli/device
// for a code pair, prints the page and the user code, and polls <origin>/api/cli/token every 5
// seconds (5 more after each slow_down or 429) until the founder allows or denies the device on
// /device, or the code's 10 minutes pass. Once allowed, the poll gives the token once, and the
// CLI keeps it in its credentials file (credentials.ts), never in the project. No line prints
// the device code or the token: the codes go in request bodies, never in a URL.
//
// Two companies on one computer: a device signed in already signs in again when the folder is
// another company's (bound.ts), or with `--another`: a folder that was never synced does not say. The sign-ins stay side by side.

export const FETCH_TIMEOUT_MS = 10_000;
/** Polls that fail to reach the server in a row before the CLI gives up. */
const MAX_FAILED_POLLS = 3;
/** The slowest interval the CLI accepts from the server or reaches by slowing down. */
const MAX_INTERVAL_SECONDS = 60;

const secret = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

const startSchema = z.object({
  device_code: secret,
  user_code: z.string().regex(/^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/),
  expires_in: z.number().int().min(1).max(600),
  interval: z.number().int().min(1).max(MAX_INTERVAL_SECONDS),
});

const pollSchema = z.discriminatedUnion("status", [
  z.object({ status: z.enum(["pending", "slow_down", "denied", "expired", "used"]) }),
  z.object({
    status: z.literal("allowed"),
    token: secret,
    company: z.object({ id: z.string().min(1).max(64), name: z.string().max(200).nullable() }),
  }),
]);

export type LoginDeps = {
  sleep: (ms: number) => Promise<void>;
  /** The device's name the founder sees on /device and the devices page. */
  hostname: () => string;
};

type Answer = { ok: true; status: number; body: unknown } | { ok: false };

/** POSTs JSON without credentials or redirects, within 10 seconds. */
async function post(io: Io, url: string, body: unknown): Promise<Answer> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  let tooOld = false;
  try {
    const response = await io.fetch(url, {
      method: "POST",
      credentials: "omit",
      redirect: "error",
      headers: {
        ...VERSION_HEADERS,
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (response.status === 426) {
      await response.body?.cancel().catch(() => undefined);
      tooOld = true;
      return { ok: false };
    }
    const text = await response.text().catch(() => "");
    let parsed: unknown;
    try {
      parsed = text === "" ? undefined : JSON.parse(text);
    } catch {
      parsed = undefined;
    }
    return { ok: true, status: response.status, body: parsed };
  } catch {
    return { ok: false };
  } finally {
    clearTimeout(timer);
    if (tooOld) throw new UpdateRequired();
  }
}

/** Prints the credentials file's refusal and returns 1. */
export function refuseCredentials(io: Io, read: Extract<CredentialsRead, { ok: false }>): number {
  const c = copy.credentials;
  const shown = printable(read.path);
  io.err(
    read.reason === "insecure"
      ? c.insecure(shown)
      : read.reason === "not_a_file"
        ? c.notAFile(shown)
        : c.unreadable(shown),
  );
  return 1;
}

export async function loginWith(args: string[], io: Io, deps: LoginDeps): Promise<number> {
  const l = copy.login;
  const another = args[0] === "--another";
  const [extra] = another ? args.slice(1) : args;
  if (extra !== undefined) {
    const shown = printable(extra);
    io.err(
      extra.startsWith("-") ? copy.unknownOption(shown) : copy.unexpectedArgument("login", shown),
    );
    io.err(copy.usage);
    return 2;
  }
  const origin = serverOrigin(io.env);
  if (origin === undefined) {
    io.err(l.badUrl);
    return 2;
  }
  const host = new URL(origin).host;

  const read = await readCredentials(io.env);
  if (!read.ok) return refuseCredentials(io, read);
  const list = signIns(read, origin);
  const root = (await findRoot(io.cwd)) ?? resolve(io.cwd);
  const owner = await folderOwner(root);
  if (list.length > 0 && !another) {
    if (owner.kind !== "company" || ownSignIn(owner, list) !== undefined) {
      io.out(l.already(host));
      return 0;
    }
    io.out(l.forThisFolder);
  }

  const label = deps.hostname().slice(0, 200);
  const started = await post(io, `${origin}/api/cli/device`, { label });
  if (!started.ok) {
    io.err(l.unreachable(host));
    return 1;
  }
  if (started.status === 429) {
    io.err(l.tooManyStarts);
    return 1;
  }
  if (started.status !== 200) {
    io.err(l.status(host, started.status));
    return 1;
  }
  const pair = startSchema.safeParse(started.body);
  if (!pair.success) {
    io.err(l.badAnswer(host));
    return 1;
  }
  const { device_code: deviceCode, user_code: userCode, expires_in: expiresIn } = pair.data;
  io.out(l.open(`${origin}/device`, userCode, Math.round(expiresIn / 60)));
  io.out(l.link(`${origin}/device?code=${userCode.replace("-", "")}`));
  io.out(l.waiting);

  const deadline = io.now().getTime() + expiresIn * 1000;
  let interval = Math.max(pair.data.interval, 5);
  let failed = 0;
  for (;;) {
    await deps.sleep(interval * 1000);
    if (io.now().getTime() >= deadline) {
      io.err(l.expired);
      return 1;
    }
    const polled = await post(io, `${origin}/api/cli/token`, { device_code: deviceCode });
    if (!polled.ok) {
      failed += 1;
      if (failed >= MAX_FAILED_POLLS) {
        io.err(l.unreachable(host));
        return 1;
      }
      continue;
    }
    failed = 0;
    if (polled.status === 429) {
      interval = Math.min(interval + 5, MAX_INTERVAL_SECONDS);
      continue;
    }
    if (polled.status !== 200) {
      io.err(l.status(host, polled.status));
      return 1;
    }
    const answer = pollSchema.safeParse(polled.body);
    if (!answer.success) {
      io.err(l.badAnswer(host));
      return 1;
    }
    const { data } = answer;
    switch (data.status) {
      case "pending":
        continue;
      case "slow_down":
        interval = Math.min(interval + 5, MAX_INTERVAL_SECONDS);
        continue;
      case "denied":
        io.err(l.denied);
        return 1;
      case "expired":
        io.err(l.expired);
        return 1;
      case "used":
        io.err(l.used);
        return 1;
      case "allowed": {
        const before = list.find((c) => c.companyId === data.company.id);
        try {
          await saveCredential(io.env, origin, {
            token: data.token,
            companyId: data.company.id,
            companyName: data.company.name,
            label,
            createdAt: io.now().toISOString(),
          });
        } catch {
          // The token works on the server but is kept nowhere: revoke it, then say so.
          await revoke(io, origin, data.token);
          io.err(l.saveFailed(printable(credentialsPath(io.env))));
          return 1;
        }
        // The company's token before this one is kept nowhere now, so it stops working too.
        const replaced = before !== undefined && before.token !== data.token;
        if (replaced && !(await revoke(io, origin, before.token))) {
          io.err(copy.logout.serverCopyStays(host, `${origin}/v2/settings/devices`));
        }
        if (owner.kind === "company" && owner.id !== data.company.id) {
          io.err(copy.sync.otherCompany(undefined));
          return 1;
        }
        io.out(
          data.company.name === null ? l.signedInNoName : l.signedIn(printable(data.company.name)),
        );
        return 0;
      }
    }
  }
}

/**
 * Revokes a token on the server: DELETE <origin>/api/cli/token with the token in the
 * Authorization header, never in the URL. True when the server no longer takes it (204, or 401
 * for a token it does not know); false when it could not be reached or answered otherwise.
 */
export async function revoke(io: Io, origin: string, token: string): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  let tooOld = false;
  try {
    const response = await io.fetch(`${origin}/api/cli/token`, {
      method: "DELETE",
      credentials: "omit",
      redirect: "error",
      headers: { ...VERSION_HEADERS, authorization: `Bearer ${token}` },
      signal: controller.signal,
    });
    await response.body?.cancel().catch(() => undefined);
    if (response.status === 426) tooOld = true;
    return response.status === 204 || response.status === 200 || response.status === 401;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
    if (tooOld) throw new UpdateRequired();
  }
}

export const login = (args: string[], io: Io): Promise<number> =>
  loginWith(args, io, {
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    hostname,
  });
