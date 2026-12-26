import { open, readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { FOLDER, loadFolder, parseAgent, writeFolderFile } from "@upstairs/core";
import { copy } from "../copy.ts";
import {
  FolderIssuesError,
  GeneratedFileError,
  SETUP_SKILLS,
  generate,
  printImported,
  readAgentsSection,
  roleTitle,
  type GenerateResult,
} from "../generate.ts";
import type { Io } from "../io.ts";
import { inGit } from "../root.ts";
import { hasCode, kindOf } from "../skills.ts";
import { UpdateRequired, VERSION_HEADERS } from "../version.ts";
import { MAX_BUNDLE_BYTES, canCheckZips, printable, readBundle } from "../zip.ts";
import { README, setupProject, writeReadme } from "./setup.ts";

/** A code from the web interview. */
const CODE = /^[A-Za-z0-9-]{6,64}$/;
const ZIP = /\.zip$/i;

/** True for a value init --from reads as a code or a zip file path. */
export function looksLikeCodeOrZip(value: string): boolean {
  return CODE.test(value) || ZIP.test(value);
}
const DEFAULT_URL = "https://buildupstairs.com";
/** Hosts that may use plain http, so a local web app can serve the result (P6). */
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1"]);
export const FETCH_TIMEOUT_MS = 10_000;
/** The subfolders of `upstairs/` the format has; each must be a real folder or absent. */
const SUBFOLDERS = ["agents", "memory", "proposal"];

type Source = { kind: "file"; value: string } | { kind: "code"; url: URL };

/** Prints a usage error and the usage line, and returns 2. */
function usage(io: Io, message: string): number {
  io.err(message);
  io.err(copy.usage);
  return 2;
}

/**
 * `<UPSTAIRS_URL>/api/init/<code>`, or `undefined` when `UPSTAIRS_URL` is not
 * an https address (http only for localhost) or carries a user, a query or a
 * fragment. An empty `UPSTAIRS_URL` counts as unset.
 */
function initUrl(env: Io["env"], code: string): URL | undefined {
  const raw =
    env.UPSTAIRS_URL === undefined || env.UPSTAIRS_URL === "" ? DEFAULT_URL : env.UPSTAIRS_URL;
  let base: URL;
  try {
    base = new URL(raw);
  } catch {
    return undefined;
  }
  const secure =
    base.protocol === "https:" || (base.protocol === "http:" && LOCAL_HOSTS.has(base.hostname));
  if (!secure || base.username !== "" || base.password !== "") return undefined;
  if (base.search !== "" || base.hash !== "") return undefined;
  return new URL(`${base.origin}${base.pathname.replace(/\/+$/, "")}/api/init/${code}`);
}

/**
 * Reads `--from <value>` or `--from=<value>` from `args`. Prints the usage
 * error and returns 2 for a missing value, an extra argument, or a value that
 * is neither a `.zip` path nor a code. Does no I/O.
 */
function parseArgs(args: string[], io: Io): Source | number {
  const [first = "", ...others] = args;
  const joined = first.startsWith("--from=");
  const value = joined ? first.slice("--from=".length) : others[0];
  const rest = joined ? others : others.slice(1);
  if (value === undefined || value === "" || value.startsWith("-")) {
    return usage(io, copy.initFrom.needsValue);
  }
  const [extra] = rest;
  if (extra !== undefined) {
    const shown = printable(extra);
    return usage(
      io,
      extra.startsWith("-") ? copy.unknownOption(shown) : copy.unexpectedArgument("init", shown),
    );
  }
  if (ZIP.test(value)) return { kind: "file", value };
  if (!CODE.test(value)) return usage(io, copy.initFrom.notACode(printable(value)));
  const url = initUrl(io.env, value);
  if (url === undefined) {
    io.err(copy.initFrom.badUrl);
    return 2;
  }
  return { kind: "code", url };
}

type Bytes = { ok: true; bytes: Uint8Array } | { ok: false; message: string };

/**
 * Reads the zip file at `value` (relative to the current folder). Refuses
 * anything that is not a regular file, and a file over 5 MB without reading
 * more than 5 MB and a byte of it.
 */
async function readZipFile(value: string, io: Io): Promise<Bytes> {
  const path = resolve(io.cwd, value);
  const shown = printable(value);
  try {
    if (!(await stat(path)).isFile()) return { ok: false, message: copy.initFrom.noFile(shown) };
    const file = await open(path, "r");
    try {
      const buffer = new Uint8Array(MAX_BUNDLE_BYTES + 1);
      let size = 0;
      while (size < buffer.length) {
        const { bytesRead } = await file.read(buffer, size, buffer.length - size, null);
        if (bytesRead === 0) break;
        size += bytesRead;
      }
      if (size > MAX_BUNDLE_BYTES) return { ok: false, message: copy.initFrom.fileTooLarge(shown) };
      return { ok: true, bytes: buffer.subarray(0, size) };
    } finally {
      await file.close();
    }
  } catch (error) {
    if (hasCode(error, "ENOENT", "ENOTDIR", "EISDIR")) {
      return { ok: false, message: copy.initFrom.noFile(shown) };
    }
    throw error;
  }
}

/**
 * The TypeError Node's fetch throws for a redirect under `redirect: "error"`:
 * `fetch failed`, caused by an `unexpected redirect` error.
 */
function isRedirectError(error: unknown): boolean {
  // "unexpected redirect" is the message undici, the fetch inside Node, gives
  // its cause; it has no error code for it. If a later Node words it
  // differently, a redirect falls through to the "could not reach" line, and
  // the init-from test with a real 302 server fails, so the change is seen.
  return (
    error instanceof TypeError &&
    error.cause instanceof Error &&
    error.cause.message === "unexpected redirect"
  );
}

/**
 * Fetches the interview result: GET, no credentials, no redirects, a 10
 * second timeout for the whole answer, and at most 5 MB read from the body.
 * A 404 or 410 means the code did not work; a redirect is refused and never
 * followed; any other answer that is not 200 is named by its status.
 */
async function download(url: URL, io: Io): Promise<Bytes> {
  const f = copy.initFrom;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  const failed = (): Bytes => ({
    ok: false,
    message: controller.signal.aborted ? f.timeout(url.host) : f.unreachable(url.host),
  });
  const tooLarge: Bytes = { ok: false, message: f.answerTooLarge(url.host) };
  try {
    let response: Response;
    try {
      response = await io.fetch(url, {
        method: "GET",
        credentials: "omit",
        redirect: "error",
        headers: { ...VERSION_HEADERS, accept: "application/zip" },
        signal: controller.signal,
      });
    } catch (error) {
      if (isRedirectError(error)) return { ok: false, message: f.redirect(url.host) };
      return failed();
    }
    const body = response.body;
    if (response.status !== 200) {
      await body?.cancel().catch(() => undefined);
      const { status } = response;
      if (status === 426) throw new UpdateRequired();
      if (status === 404 || status === 410) return { ok: false, message: f.expired };
      if (status >= 300 && status < 400) return { ok: false, message: f.redirect(url.host) };
      return { ok: false, message: f.status(url.host, status) };
    }
    if (Number(response.headers.get("content-length") ?? 0) > MAX_BUNDLE_BYTES) {
      await body?.cancel().catch(() => undefined);
      return tooLarge;
    }
    if (body === null) return { ok: true, bytes: new Uint8Array() };
    const reader = body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_BUNDLE_BYTES) {
          await reader.cancel().catch(() => undefined);
          return tooLarge;
        }
        chunks.push(value);
      }
    } catch {
      return failed();
    }
    const bytes = new Uint8Array(size);
    let at = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, at);
      at += chunk.byteLength;
    }
    return { ok: true, bytes };
  } finally {
    clearTimeout(timer);
  }
}

function printIssues(io: Io, heading: string, issues: { path: string; message: string }[]): void {
  io.err(heading);
  for (const issue of issues) {
    const message = printable(issue.message);
    io.err(issue.path === "" ? message : copy.issue(printable(issue.path), message));
  }
}

const AGENTS_PREFIX = `${FOLDER}/agents/`;
const PROPOSAL_PREFIX = `${FOLDER}/proposal/`;

/**
 * The bundle's files by the path init --from writes them to. Spec 6.2: an
 * agent joins the team only when the founder accepts it, and the CLI cannot
 * tell where a zip came from, so an agent in the bundle's `agents/` is
 * written to `upstairs/proposal/`. readBundle refuses one agent in both.
 */
function projectPaths(bundle: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, text] of Object.entries(bundle)) {
    const path = name.startsWith(AGENTS_PREFIX)
      ? PROPOSAL_PREFIX + name.slice(AGENTS_PREFIX.length)
      : name;
    out[path] = text;
  }
  return out;
}

/** What is at `<root>/<name>` compared with `text`. */
async function compare(
  root: string,
  name: string,
  text: string,
): Promise<"absent" | "same" | "other"> {
  const path = join(root, ...name.split("/"));
  const kind = await kindOf(path);
  if (kind === "absent") return "absent";
  if (kind === "file" && (await readFile(path)).equals(Buffer.from(text, "utf8"))) return "same";
  return "other";
}

type Plan = {
  /** The files to write, by project path, with `company.md` last. */
  writes: [string, string][];
  /** The proposals the bundle holds, by project path, written now or already there. */
  proposals: [string, string][];
};

/**
 * Checks the project before a bundle file is written: the subfolders of
 * `upstairs/` are real folders, no bundle path holds something else (a file
 * with the same text is fine, so a stopped run can finish), a proposal's slug
 * is not in `upstairs/agents/` with other text (with the same text the agent
 * is on the team and is not proposed again), the files already in
 * `upstairs/` have no issues, and the `AGENTS.md` section is not broken.
 * Prints the refusal and returns what to write, or `undefined`.
 */
async function preflight(
  root: string,
  files: Record<string, string>,
  io: Io,
): Promise<Plan | undefined> {
  for (const sub of SUBFOLDERS) {
    const kind = await kindOf(join(root, FOLDER, sub));
    if (kind !== "absent" && kind !== "dir") {
      io.err(copy.initFrom.notAFolder(`${FOLDER}/${sub}`));
      return undefined;
    }
  }
  const writes: [string, string][] = [];
  const proposals: [string, string][] = [];
  for (const [name, text] of Object.entries(files)) {
    if (name.startsWith(PROPOSAL_PREFIX)) {
      const onTeam = AGENTS_PREFIX + name.slice(PROPOSAL_PREFIX.length);
      const team = await compare(root, onTeam, text);
      if (team === "same") continue;
      if (team === "other") {
        io.err(copy.initFrom.exists(onTeam));
        return undefined;
      }
      proposals.push([name, text]);
    }
    const here = await compare(root, name, text);
    if (here === "absent") writes.push([name, text]);
    if (here === "other") {
      io.err(copy.initFrom.exists(name));
      return undefined;
    }
  }
  const { issues } = await loadFolder(root);
  const found = issues.filter((issue) => !Object.hasOwn(files, issue.path));
  if (found.length > 0) {
    printIssues(io, copy.initFrom.folderIssues, found);
    return undefined;
  }
  try {
    await readAgentsSection(root);
  } catch (error) {
    if (error instanceof GeneratedFileError) {
      io.err(error.message);
      return undefined;
    }
    throw error;
  }
  // company.md goes last: a run that stops midway leaves no company.md, so
  // running the command again is not refused and finishes the folder.
  const last = `${FOLDER}/company.md`;
  writes.sort(([a], [b]) => (a === last ? 1 : b === last ? -1 : a.localeCompare(b)));
  proposals.sort(([a], [b]) => a.localeCompare(b));
  return { writes, proposals };
}

/** One line per proposal: its slug, name and role title. */
function printProposals(io: Io, proposals: [string, string][]): void {
  for (const [path, text] of proposals) {
    const agent = parseAgent(text, path);
    if (!agent.ok) throw new Error(`${path} passed readBundle but does not parse`);
    const { slug, name, role } = agent.value;
    const shown = (s: string): string => printable(s.replace(/\s+/g, " ").trim());
    io.out(copy.initFrom.proposed(slug, shown(name), shown(roleTitle(role))));
  }
}

/**
 * `upstairs init --from <code|file.zip>`: takes the web interview's result
 * into the project. A value ending in `.zip` is read from disk; any other must
 * be a code, fetched from `<UPSTAIRS_URL>/api/init/<code>` (default
 * `https://buildupstairs.com`). Refuses what `init` refuses. Checks the whole
 * bundle and the project first and writes nothing on any issue; then writes
 * every file through core `writeFolderFile`, the README, and the generated
 * files (`AGENTS.md`, skills). Every agent in the bundle becomes a proposal
 * in `upstairs/proposal/`; nothing from a bundle reaches `upstairs/agents/`
 * or `.claude/agents/` before the founder runs `team accept` (spec 6.2). A
 * code works once, so a run that downloaded a code's bundle and then wrote
 * nothing or stopped says the code is used up.
 */
export async function initFrom(args: string[], io: Io): Promise<number> {
  const source = parseArgs(args, io);
  if (typeof source === "number") return source;
  if (!canCheckZips()) {
    io.err(copy.bundle.noCrc32);
    return 1;
  }

  const project = await setupProject(io);
  if (typeof project === "number") return project;
  const { root, folder } = project;

  let read: Bytes;
  if (source.kind === "file") {
    read = await readZipFile(source.value, io);
  } else {
    io.out(copy.initFrom.fetching(source.url.host));
    read = await download(source.url, io);
  }
  if (!read.ok) {
    io.err(read.message);
    return 1;
  }
  // A code works once: from here on, a run that writes nothing or stops says it is used up,
  // after its refusal line, because running the command again needs a new code.
  const stopped = (): number => {
    if (source.kind === "code") io.err(copy.initFrom.codeUsedUp);
    return 1;
  };

  const bundle = readBundle(read.bytes);
  if (!bundle.ok) {
    printIssues(io, copy.initFrom.bundleIssues, bundle.issues);
    return stopped();
  }
  const plan = await preflight(root, projectPaths(bundle.value), io);
  if (plan === undefined) return stopped();

  try {
    for (const [name, text] of plan.writes) {
      await writeFolderFile(root, name.slice(FOLDER.length + 1), text);
      io.out(copy.init.wrote(name));
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    io.err(copy.initFrom.writeFailed(printable(message.replace(/\s+/g, " ").trim())));
    return stopped();
  }
  if (await writeReadme(folder)) io.out(copy.init.wrote(`${FOLDER}/${README}`));

  let result: GenerateResult;
  try {
    result = await generate(root, io);
  } catch (error) {
    if (error instanceof FolderIssuesError) printIssues(io, error.message, error.issues);
    else if (error instanceof GeneratedFileError) io.err(error.message);
    else throw error;
    io.err(copy.initFrom.generateFailed);
    return 1;
  }
  for (const path of result.written) io.out(copy.init.wrote(path));
  printImported(io, result);
  for (const path of result.skipped) io.err(copy.leftAlone(path));
  const setupMissing = result.missingSkills.filter((name) => SETUP_SKILLS.includes(name));
  for (const name of result.missingSkills) {
    if (!SETUP_SKILLS.includes(name)) io.err(copy.initFrom.notShipped(name));
  }
  if (setupMissing.length > 0) {
    for (const name of setupMissing) io.err(copy.init.missingSkill(name));
    return 1;
  }
  io.out(copy.initFrom.ready(root));
  printProposals(io, plan.proposals);
  io.out(plan.proposals.length > 0 ? copy.initFrom.nextProposals : copy.initFrom.next);
  if (await inGit(root)) io.out(copy.initFrom.offerWeek);
  return 0;
}
