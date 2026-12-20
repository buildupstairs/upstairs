import { readdir, readFile, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  FOLDER,
  appendDecision,
  isSlug,
  loadFolder,
  parseAgent,
  parseDecisions,
  parsePlan,
  renderAgent,
  renderDecisions,
  writeFolderFile,
  type Agent,
  type Decision,
  type Issue,
} from "@upstairs/core";
import { StoreError } from "@upstairs/core/store";
import { proposeTeam } from "@upstairs/templates";
import { copy } from "../copy.ts";
import {
  FolderIssuesError,
  GeneratedFileError,
  generate,
  printImported,
  roleTitle,
} from "../generate.ts";
import { isBusy, withFolderLock } from "../folder-write.ts";
import type { Io } from "../io.ts";
import { findRoot } from "../root.ts";
import { hasCode, kindOf } from "../skills.ts";
// Founder text on one printed line, without control or bidi characters.
import { oneLine as flat } from "../text.ts";
import { printSetup } from "../tools.ts";

type Dir = "proposal" | "agents";
const DIRS: readonly Dir[] = ["proposal", "agents"];
const DECISIONS = "decisions.md";

/** One file in `upstairs/proposal/` or `upstairs/agents/`. */
type AgentFile =
  | { kind: "absent" }
  | { kind: "agent"; text: string; agent: Agent }
  | { kind: "broken"; issues: Issue[] };

/** A path relative to the project root, as the CLI prints it. */
function rel(dir: Dir, name: string): string {
  return `${FOLDER}/${dir}/${name}`;
}

function member(agent: Agent): string {
  return copy.team.member(flat(agent.name), flat(roleTitle(agent.role)));
}

/** The founder's date today, `YYYY-MM-DD`, in the local time of this machine. */
function today(io: Io): string {
  const now = io.now();
  const two = (n: number): string => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}

function usage(io: Io, message: string): number {
  io.err(message);
  io.err(copy.team.usage);
  return 2;
}

/** A usage error for a subcommand that takes no argument, else `undefined`. */
function noArguments(sub: string, args: string[], io: Io): number | undefined {
  const [arg] = args;
  if (arg === undefined) return undefined;
  return usage(
    io,
    arg.startsWith("-") ? copy.unknownOption(arg) : copy.unexpectedArgument(`team ${sub}`, arg),
  );
}

function printIssues(io: Io, heading: string, issues: Issue[]): void {
  io.err(heading);
  for (const issue of issues) io.err(copy.issue(issue.path, issue.message));
}

/**
 * The project root, when it holds a real `upstairs/` folder whose `proposal/`
 * and `agents/` are real folders or absent. Prints why not and returns
 * `undefined` otherwise, so no command reads or writes through a symlink.
 */
async function companyRoot(io: Io): Promise<string | undefined> {
  const root = (await findRoot(io.cwd)) ?? resolve(io.cwd);
  const kind = await kindOf(join(root, FOLDER));
  if (kind === "absent") {
    io.err(copy.team.noFolder);
    return undefined;
  }
  if (kind !== "dir") {
    io.err(copy.team.notAFolder(FOLDER));
    return undefined;
  }
  for (const dir of DIRS) {
    const sub = await kindOf(join(root, FOLDER, dir));
    if (sub !== "absent" && sub !== "dir") {
      io.err(copy.team.notAFolder(`${FOLDER}/${dir}`));
      return undefined;
    }
  }
  return root;
}

/** The `.md` names in `upstairs/<dir>/`, sorted, without dotfiles. */
async function markdownNames(root: string, dir: Dir): Promise<string[]> {
  try {
    const names = await readdir(join(root, FOLDER, dir));
    return names.filter((n) => n.endsWith(".md") && !n.startsWith(".")).sort();
  } catch (error) {
    if (hasCode(error, "ENOENT")) return [];
    throw error;
  }
}

/** Reads one agent file without following a symlink at its path. */
async function readAgentFile(root: string, dir: Dir, name: string): Promise<AgentFile> {
  const path = rel(dir, name);
  const kind = await kindOf(join(root, FOLDER, dir, name));
  if (kind === "absent") return { kind: "absent" };
  if (kind !== "file") return { kind: "broken", issues: [{ path, message: copy.team.notAFile }] };
  const text = await readFile(join(root, FOLDER, dir, name), "utf8");
  const parsed = parseAgent(text, path);
  return parsed.ok
    ? { kind: "agent", text, agent: parsed.value }
    : { kind: "broken", issues: parsed.issues };
}

/** The text of `decisions.md`, `undefined` when it is absent. */
async function decisionsText(root: string): Promise<string | undefined> {
  if ((await kindOf(join(root, FOLDER, DECISIONS))) !== "file") return undefined;
  return readFile(join(root, FOLDER, DECISIONS), "utf8");
}

/** The founder's decisions and the text they come from, `[]` when the file is absent, or its issues. */
async function readDecisions(
  root: string,
): Promise<
  { ok: true; entries: Decision[]; text: string | undefined } | { ok: false; issues: Issue[] }
> {
  const path = `${FOLDER}/${DECISIONS}`;
  const kind = await kindOf(join(root, FOLDER, DECISIONS));
  if (kind === "absent") return { ok: true, entries: [], text: undefined };
  if (kind !== "file") return { ok: false, issues: [{ path, message: copy.team.notAFile }] };
  const text = await readFile(join(root, FOLDER, DECISIONS), "utf8");
  const parsed = parseDecisions(text, path);
  return parsed.ok ? { ok: true, entries: parsed.value, text } : parsed;
}

/**
 * Refuses as busy when `decisions.md` no longer holds the text the command read: someone wrote
 * it without the folder's lock (a hand edit). Checked right before the first write, so the
 * command changes nothing then.
 */
async function unchanged(root: string, text: string | undefined): Promise<void> {
  if ((await decisionsText(root)) !== text) {
    throw new StoreError("busy", copy.busy, `${FOLDER}/${DECISIONS}`);
  }
}

/**
 * The ids of the open plan items that name `slug`, read before the agent
 * leaves the team. `[]` when `plan.md` is absent or does not parse.
 */
async function openItemsFor(root: string, slug: string): Promise<string[]> {
  const path = `${FOLDER}/plan.md`;
  if ((await kindOf(join(root, path))) !== "file") return [];
  const plan = parsePlan(await readFile(join(root, path), "utf8"), path);
  if (!plan.ok) return [];
  return plan.value.items.filter((i) => !i.done && i.agent === slug).map((i) => i.id);
}

/**
 * Runs `generate` and prints what it did. `changed`: the command changed
 * `upstairs/` before, so a refusal says how to finish the generated files.
 * `setup`: `team apply` ends with one setup line per detected tool (P2c).
 */
async function regenerate(root: string, io: Io, changed: boolean, setup = false): Promise<number> {
  let result;
  try {
    result = await generate(root, io);
  } catch (error) {
    if (error instanceof FolderIssuesError) {
      printIssues(io, error.message, error.issues);
    } else if (error instanceof GeneratedFileError) {
      io.err(error.message);
    } else {
      throw error;
    }
    if (changed) io.err(copy.team.notApplied);
    return 1;
  }
  for (const path of result.written) io.out(copy.team.wrote(path));
  for (const path of result.removed) io.out(copy.team.deleted(path));
  printImported(io, result);
  for (const path of result.skipped) io.err(copy.leftAlone(path));
  for (const skill of result.missingSkills) io.err(copy.team.notShipped(skill));
  const wrote = result.written.length > 0 || result.removed.length > 0 || result.imported;
  if (!changed && !wrote) {
    io.out(copy.team.upToDate);
  }
  if (setup) await printSetup(root, io);
  return 0;
}

async function propose(root: string, io: Io): Promise<number> {
  const { folder, issues } = await loadFolder(root);
  const needed = new Set([`${FOLDER}/company.md`, `${FOLDER}/plan.md`]);
  const found = issues.filter((i) => needed.has(i.path));
  const { company, plan } = folder;
  if (found.length > 0 || company === undefined || plan === undefined) {
    printIssues(io, copy.team.proposeIssues, found);
    return 1;
  }
  for (const agent of proposeTeam(company)) {
    const name = `${agent.slug}.md`;
    if ((await kindOf(join(root, FOLDER, "proposal", name))) !== "absent") {
      io.out(copy.team.kept(rel("proposal", name)));
      continue;
    }
    if ((await kindOf(join(root, FOLDER, "agents", name))) !== "absent") {
      const onTeam = folder.agents?.find((a) => a.slug === agent.slug) ?? agent;
      io.out(copy.team.onTeam(flat(onTeam.name), rel("agents", name)));
      continue;
    }
    await writeFolderFile(root, `proposal/${name}`, renderAgent(agent));
    io.out(
      copy.team.proposed(
        flat(agent.name),
        flat(roleTitle(agent.role)),
        flat(agent.goal),
        rel("proposal", name),
      ),
    );
  }
  io.out(copy.team.proposeNext);
  return 0;
}

async function show(root: string, io: Io): Promise<number> {
  let broken = false;
  const sections: [Dir, string, string][] = [
    ["proposal", copy.team.proposedHeading, copy.team.noneProposed],
    ["agents", copy.team.teamHeading, copy.team.noneOnTeam],
  ];
  for (const [i, [dir, heading, none]] of sections.entries()) {
    if (i > 0) io.out("");
    io.out(heading);
    const names = await markdownNames(root, dir);
    if (names.length === 0) io.out(none);
    for (const name of names) {
      const file = await readAgentFile(root, dir, name);
      if (file.kind === "agent") {
        const { slug, name: display, role, goal } = file.agent;
        io.out(copy.team.line(slug, flat(display), flat(roleTitle(role)), flat(goal)));
      } else if (file.kind === "broken") {
        broken = true;
        for (const issue of file.issues) io.err(copy.issue(issue.path, issue.message));
      }
    }
  }
  return broken ? 1 : 0;
}

type Move = { slug: string; text: string; agent: Agent };

/**
 * All or nothing: every named proposal must parse and have a free place in
 * `upstairs/agents/`, and `decisions.md` must parse, before anything moves.
 */
async function accept(root: string, io: Io, all: boolean, slugs: string[]): Promise<number> {
  const issues: Issue[] = [];
  const problems: string[] = [];
  const moves: Move[] = [];
  const onTeam: string[] = [];
  const names = all ? await markdownNames(root, "proposal") : slugs.map((s) => `${s}.md`);

  for (const name of names) {
    const slug = name.slice(0, -".md".length);
    const proposal = await readAgentFile(root, "proposal", name);
    if (proposal.kind === "broken") {
      issues.push(...proposal.issues);
      continue;
    }
    const target = await readAgentFile(root, "agents", name);
    const targetKind = await kindOf(join(root, FOLDER, "agents", name));
    if (targetKind !== "absent" && targetKind !== "file") {
      issues.push({ path: rel("agents", name), message: copy.team.notAFile });
    } else if (proposal.kind === "absent") {
      if (target.kind === "absent") problems.push(copy.team.noProposal(slug));
      else {
        const display = target.kind === "agent" ? flat(target.agent.name) : slug;
        onTeam.push(copy.team.onTeam(display, rel("agents", name)));
      }
    } else if (target.kind !== "absent") {
      problems.push(copy.team.proposedAgain(slug));
    } else {
      moves.push({ slug, text: proposal.text, agent: proposal.agent });
    }
  }

  let entries: Decision[] = [];
  let read: string | undefined;
  if (moves.length > 0 && issues.length === 0 && problems.length === 0) {
    const log = await readDecisions(root);
    if (log.ok) {
      entries = log.entries;
      read = log.text;
    } else issues.push(...log.issues);
  }
  if (issues.length > 0) printIssues(io, copy.team.acceptIssues, issues);
  for (const line of problems) io.err(line);
  if (issues.length > 0 || problems.length > 0) return 1;

  if (moves.length === 0) {
    for (const line of onTeam) io.out(line);
    if (all) io.out(copy.team.noProposals);
    return 0;
  }

  const appended = appendDecision(entries, {
    date: today(io),
    origin: "founder",
    source: "upstairs team accept",
    text: copy.team.acceptedDecision(moves.map((m) => member(m.agent))),
  });
  if (!appended.ok) {
    printIssues(io, copy.team.acceptIssues, appended.issues);
    return 1;
  }
  const decisions = renderDecisions(appended.value);
  const id = appended.value.at(-1)?.id ?? "";

  // Agent files first, then the proposals, then the decision. Nothing is
  // printed before the decision is written: a closed stdout must not stop the
  // command between an agent joining the team and the founder's decision.
  await unchanged(root, read);
  for (const m of moves) await writeFolderFile(root, `agents/${m.slug}.md`, m.text);
  for (const m of moves) await unlink(join(root, FOLDER, "proposal", `${m.slug}.md`));
  await writeFolderFile(root, DECISIONS, decisions);

  for (const line of onTeam) io.out(line);
  for (const m of moves) {
    io.out(copy.team.moved(rel("proposal", `${m.slug}.md`), rel("agents", `${m.slug}.md`)));
  }
  io.out(copy.team.recorded(id));
  return regenerate(root, io, true);
}

/**
 * Deletes the proposal for `slug`, or, when there is none, takes the accepted
 * agent off the team with a founder decision and runs `generate`.
 */
async function remove(root: string, io: Io, slug: string): Promise<number> {
  const name = `${slug}.md`;
  const proposalKind = await kindOf(join(root, FOLDER, "proposal", name));
  const agentKind = await kindOf(join(root, FOLDER, "agents", name));
  if (proposalKind === "file") {
    await unlink(join(root, FOLDER, "proposal", name));
    io.out(copy.team.deleted(rel("proposal", name)));
    if (agentKind !== "absent") io.out(copy.team.stillOnTeam(slug));
    return 0;
  }
  const notFiles: Issue[] = [];
  if (proposalKind !== "absent")
    notFiles.push({ path: rel("proposal", name), message: copy.team.notAFile });
  if (agentKind !== "absent" && agentKind !== "file") {
    notFiles.push({ path: rel("agents", name), message: copy.team.notAFile });
  }
  if (notFiles.length > 0) {
    printIssues(io, copy.team.removeIssues, notFiles);
    return 1;
  }
  if (agentKind === "absent") {
    io.err(copy.team.nothingToRemove(slug));
    return 1;
  }

  const file = await readAgentFile(root, "agents", name);
  const who = file.kind === "agent" ? member(file.agent) : slug;
  const log = await readDecisions(root);
  if (!log.ok) {
    printIssues(io, copy.team.removeIssues, log.issues);
    return 1;
  }
  const appended = appendDecision(log.entries, {
    date: today(io),
    origin: "founder",
    source: "upstairs team remove",
    text: copy.team.removedDecision(who),
  });
  if (!appended.ok) {
    printIssues(io, copy.team.removeIssues, appended.issues);
    return 1;
  }
  const decisions = renderDecisions(appended.value);
  const left = await openItemsFor(root, slug);

  // Both writes before the first line, as in accept.
  await unchanged(root, log.text);
  await unlink(join(root, FOLDER, "agents", name));
  await writeFolderFile(root, DECISIONS, decisions);
  io.out(copy.team.deleted(rel("agents", name)));
  io.out(copy.team.recorded(appended.value.at(-1)?.id ?? ""));
  const code = await regenerate(root, io, true);
  // plan.md stays as the founder wrote it; doctor reports these items too.
  for (const id of left) io.out(copy.team.planItemLeft(flat(id), slug));
  return code;
}

type Parsed =
  | { sub: "show" | "propose" | "apply" }
  | { sub: "accept"; all: boolean; slugs: string[] }
  | { sub: "remove"; slug: string }
  | { sub: "help" };

/** Reads the arguments; prints a usage error and returns its exit code when they are wrong. */
function parseArgs(args: string[], io: Io): Parsed | number {
  const [sub, ...rest] = args;
  if (sub === undefined) return { sub: "show" };
  if (sub === "-h" || sub === "--help") return { sub: "help" };
  if (sub === "show" || sub === "propose" || sub === "apply") {
    return noArguments(sub, rest, io) ?? { sub };
  }
  if (sub === "accept" || sub === "remove") {
    let all = false;
    const slugs: string[] = [];
    for (const arg of rest) {
      if (arg === "--all" && sub === "accept") all = true;
      else if (arg.startsWith("-")) return usage(io, copy.unknownOption(arg));
      else if (!isSlug(arg)) return usage(io, copy.team.notSlug(arg));
      else if (!slugs.includes(arg)) slugs.push(arg);
    }
    if (sub === "remove") {
      const [slug] = slugs;
      if (slug === undefined || rest.length !== 1) return usage(io, copy.team.removeNeedsSlug);
      return { sub, slug };
    }
    if (all && slugs.length > 0) return usage(io, copy.team.allOrSlugs);
    if (!all && slugs.length === 0) return usage(io, copy.team.acceptNeedsSlugs);
    return { sub, all, slugs };
  }
  return usage(
    io,
    sub.startsWith("-") ? copy.unknownOption(sub) : copy.team.unknownSubcommand(sub),
  );
}

/**
 * `upstairs team`: `show` (the default), `propose`, `accept <slug...>` or
 * `accept --all`, `remove <slug>` and `apply`. Only `accept` and `remove`
 * write a decision, with origin `founder`, and both run under the folder's
 * lock; nothing reaches `upstairs/agents/` or the generated files before the
 * founder accepts (spec 6.2).
 */
export async function team(args: string[], io: Io): Promise<number> {
  const parsed = parseArgs(args, io);
  if (typeof parsed === "number") return parsed;
  if (parsed.sub === "help") {
    io.out(copy.team.usage);
    return 0;
  }
  const root = await companyRoot(io);
  if (root === undefined) return 1;
  switch (parsed.sub) {
    case "show":
      return show(root, io);
    case "propose":
      return propose(root, io);
    case "apply":
      return regenerate(root, io, false, true);
    case "accept":
      return locked(root, io, () => accept(root, io, parsed.all, parsed.slugs));
    case "remove":
      return locked(root, io, () => remove(root, io, parsed.slug));
  }
}

/**
 * Runs a command that writes `upstairs/` under the folder's lock, the one `upstairs mcp` and
 * sync take, so it reads every file it changes under the lock and no writer's change is lost
 * (the precondition of decision 208). A lock that stays taken is one line and exit 1.
 */
async function locked(root: string, io: Io, work: () => Promise<number>): Promise<number> {
  try {
    return await withFolderLock(root, work);
  } catch (error) {
    if (!isBusy(error)) throw error;
    io.err(copy.busy);
    return 1;
  }
}
