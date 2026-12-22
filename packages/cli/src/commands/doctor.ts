import { lstat, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  CHECK_VERSION,
  COMPANY_TOPICS,
  FOLDER,
  FOLDER_FORMAT,
  FolderFormatTooNew,
  checkSkill,
  isBoundIssue,
  isSlug,
  loadFolder,
  LOCK_FILE,
  MISSING_FILE,
  parseSchedule,
  STALE_LOCK_MS,
  topicLineFacts,
  topicPath,
  unknownAgentKeys,
  unknownPlanFields,
  validateFolder,
  type BoundIssue,
  type Issue,
} from "@upstairs/core";
import { KNOWN_KINDS } from "@upstairs/templates";
import { CLAUDE_LOCAL_FILE, claudeImport, localImport } from "../claude-md.ts";
import { copy, plainIssue, plainPlace } from "../copy.ts";
import {
  AGENTS_FILE,
  FolderIssuesError,
  GeneratedFileError,
  expectedFiles,
  isClaudeCode,
  isSectionCurrent,
  planSubagents,
  readAgentsSection,
  type Expected,
} from "../generate.ts";
import { IMPORT_RECORD, readImportRecord, type ImportRecord } from "../import-record.ts";
import type { Io } from "../io.ts";
import { findRoot } from "../root.ts";
import { Stop, digestMedia, readSkillFolder, type MediaDigest } from "../skill-folder.ts";
import {
  AGENTS_SKILLS,
  CLAUDE_SKILLS,
  blockedAt,
  hasCode,
  kindOf,
  shippedSkills,
  skillState,
  type SkillDir,
} from "../skills.ts";
import { oneLine } from "../text.ts";
import { CLI_VERSION } from "../version.ts";

/**
 * The Node versions upstairs runs on, as `engines` in package.json says
 * (`^20.15.0 || >=22.2.0`): the ones with zlib.crc32, which Node 21 and
 * 22.0 to 22.1 lack.
 */
function isSupportedNode(major: number, minor: number): boolean {
  if (major === 20) return minor >= 15;
  if (major === 22) return minor >= 2;
  return major > 22;
}

/** The `validateFolder` issue for a plan item whose agent has no file. */
const NO_AGENT_FILE = new RegExp(`^(P[0-9]+): agent (.+) has no file in ${FOLDER}/agents$`);

/**
 * Reads the arguments of a command that takes none. Returns the exit code
 * when the command is done (`--help`, or a usage error), else `undefined`.
 */
export function noArguments(
  command: string,
  usage: string,
  args: string[],
  io: Io,
): number | undefined {
  const [arg] = args;
  if (arg === undefined) return undefined;
  if (args.length === 1 && (arg === "-h" || arg === "--help")) {
    io.out(usage);
    return 0;
  }
  io.err(arg.startsWith("-") ? copy.unknownOption(arg) : copy.unexpectedArgument(command, arg));
  io.err(usage);
  return 2;
}

/**
 * Why upstairs cannot read the company folder at `root`, or `undefined` when
 * it can: `upstairs/` is absent, or it, `upstairs/proposal`,
 * `upstairs/agents` or `upstairs/memory` is a file or a symlink. The team
 * commands refuse the same paths, so status and doctor read only what they
 * would write.
 */
export async function folderProblem(
  root: string,
): Promise<{ kind: "absent" } | { kind: "notAFolder"; path: string } | undefined> {
  const kind = await kindOf(join(root, FOLDER));
  if (kind === "absent") return { kind };
  if (kind !== "dir") return { kind: "notAFolder", path: FOLDER };
  for (const dir of ["proposal", "agents", "memory"]) {
    const sub = await kindOf(join(root, FOLDER, dir));
    if (sub !== "absent" && sub !== "dir") return { kind: "notAFolder", path: `${FOLDER}/${dir}` };
  }
  return undefined;
}

/** Collects the lines doctor prints and counts the problems. */
class Report {
  problems = 0;
  /** The problems that are founder lines: they wait for the founder (decision 764). */
  founderLines = 0;
  private readonly io: Io;
  constructor(io: Io) {
    this.io = io;
  }
  ok(what: string): void {
    this.io.out(copy.doctor.ok(what));
  }
  /** A problem: its line says how to fix it; `more` adds lines to the same problem. */
  problem(line: string, ...more: string[]): void {
    this.problems += 1;
    this.io.out(line);
    for (const extra of more) this.io.out(extra);
  }
  /** A problem on a line of the founder's: only the founder changes it, so the closing line says it waits. */
  founderProblem(line: string): void {
    this.founderLines += 1;
    this.problem(line);
  }
  /** Information that needs no fix, such as a file upstairs left alone. */
  note(line: string): void {
    this.io.out(line);
  }
  done(): number {
    const d = copy.doctor;
    this.io.out(
      this.problems === 0
        ? d.passed
        : this.founderLines === 0
          ? d.failed(this.problems)
          : d.failedFounder(this.problems, this.founderLines),
    );
    return this.problems === 0 ? 0 : 1;
  }
}

function checkNode(io: Io, report: Report): void {
  const version = oneLine(io.nodeVersion);
  const [major, minor] = version.split(".").map(Number);
  const supported =
    major !== undefined &&
    minor !== undefined &&
    Number.isInteger(major) &&
    Number.isInteger(minor) &&
    isSupportedNode(major, minor);
  if (version !== "" && supported) {
    report.ok(copy.doctor.node(version));
  } else {
    report.problem(copy.doctor.oldNode(version));
  }
}

/**
 * The fix for a plan item whose agent has no file. Taking an agent onto the
 * team is the founder's decision, so the line has the coding agent ask, and
 * names `team accept <slug>` only when that proposal is there to accept.
 */
async function noAgentFix(root: string, id: string, slug: string): Promise<string> {
  const d = copy.doctor;
  const shownId = oneLine(id);
  const shown = oneLine(slug);
  const proposed =
    isSlug(slug) && (await kindOf(join(root, FOLDER, "proposal", `${slug}.md`))) === "file";
  return proposed ? d.noAgentAccept(shownId, shown) : d.noAgentBuilder(shownId, shown);
}

/** The fix line for a field over the database's bounds: one line per field. */
export function boundFix(issue: BoundIssue): string {
  const d = copy.doctor;
  const path = oneLine(issue.path);
  const field = plainPlace(oneLine(issue.field));
  if (issue.problem === "too_long") return d.tooLong(path, field, issue.count, issue.max);
  if (issue.problem === "line_break") return d.lineBreak(path, field);
  if (issue.problem === "empty") return d.emptyField(path, field);
  if (issue.problem === "too_large") return d.numberTooLarge(path, field, issue.max);
  return d.nulCharacter(path, field);
}

/** The `validateFolder` issues, each with its fix. */
async function checkFiles(root: string, issues: Issue[], report: Report): Promise<void> {
  const d = copy.doctor;
  const company = `${FOLDER}/company.md`;
  const plan = `${FOLDER}/plan.md`;
  const noCompany = issues.some((i) => i.path === company && i.message === MISSING_FILE);
  // A broken agent file gives its own issue; the plan item that names it
  // then gets "has no file" too, which would point at the wrong fix.
  const broken = new Set(issues.map((i) => i.path));
  for (const issue of issues) {
    const message = oneLine(issue.message).replace(/[.\s]+$/, "");
    const path = oneLine(issue.path);
    if (isBoundIssue(issue)) {
      report.problem(boundFix(issue));
    } else if (issue.message === MISSING_FILE && issue.path === company) {
      report.problem(copy.noCompany);
    } else if (issue.message === MISSING_FILE && issue.path === plan) {
      if (!noCompany) report.problem(d.noPlan);
    } else if (issue.path === plan && NO_AGENT_FILE.test(issue.message)) {
      const [, id = "", slug = ""] = NO_AGENT_FILE.exec(issue.message) ?? [];
      if (broken.has(`${FOLDER}/agents/${slug}.md`)) continue;
      report.problem(d.noAgentFile(path, message), await noAgentFix(root, id, slug));
    } else {
      report.problem(d.issue(path, plainIssue(message)));
    }
  }
  if (issues.length === 0) report.ok(d.files);
}

/**
 * A note when `upstairs/<LOCK_FILE>` is older than STALE_LOCK_MS: an Upstairs
 * server stopped while it held the write lock. It is not a problem, since the
 * next write of a server replaces a stale lock, as FolderStore does. A lock a
 * server holds now gives no line. Only a regular file counts.
 */
async function checkLock(root: string, io: Io, report: Report): Promise<void> {
  const path = `${FOLDER}/${LOCK_FILE}`;
  let info;
  try {
    info = await lstat(join(root, path));
  } catch (error) {
    if (hasCode(error, "ENOENT", "ENOTDIR")) return;
    throw error;
  }
  if (!info.isFile()) return;
  if (io.now().getTime() - info.mtimeMs > STALE_LOCK_MS) report.note(copy.doctor.staleLock(path));
}

/**
 * A note for each agent whose schedule is text the cloud cannot read (decision D1): it never
 * runs there. A note, not a problem, so the exit code stays. An empty schedule is checkFiles'
 * problem already.
 */
async function checkSchedules(root: string, report: Report): Promise<void> {
  // validateFolder returns issues only, not the folder it read, so this reads the agent files again.
  const { folder } = await loadFolder(root);
  for (const agent of folder.agents ?? []) {
    const text = agent.schedule;
    if (text === undefined || text.trim() === "" || parseSchedule(text) !== null) continue;
    const path = `${FOLDER}/agents/${oneLine(agent.slug)}.md`;
    report.note(copy.doctor.badSchedule(oneLine(agent.slug), path, oneLine(text)));
  }
}

/**
 * A note for each place with keys this version does not know (0.1.2): the plan's top, a plan item
 * or an agent file. They stay in the file; not a problem, so doctor passes.
 */
async function checkUnknownFields(report: Report, root: string): Promise<void> {
  const { folder } = await loadFolder(root);
  const note = (file: string, id: string | undefined, keys: string[]): void =>
    report.note(copy.doctor.unknownFields(`${FOLDER}/${file}`, id, keys.map(oneLine)));
  if (folder.plan !== undefined) {
    for (const { id, keys } of unknownPlanFields(folder.plan)) note("plan.md", id, keys);
  }
  for (const agent of folder.agents ?? []) {
    const keys = unknownAgentKeys(agent);
    if (keys.length > 0) note(`agents/${agent.slug}.md`, undefined, keys);
  }
}

/**
 * The five company topics (C3 1.1): an ok line naming the ones with no file yet (an empty
 * topic is allowed), and a problem for each `quality` or `lessons` line the brief would leave
 * out because it has no known scope. A founder line's problem says the founder decides.
 */
async function checkTopics(root: string, report: Report): Promise<void> {
  const d = copy.doctor;
  const { folder } = await loadFolder(root);
  const memory = new Map((folder.memory ?? []).map((file) => [file.slug, file]));
  const agents = (folder.agents ?? []).map((agent) => agent.slug).sort();
  const example = agents[0] ?? "wren";
  report.ok(d.topics(COMPANY_TOPICS.filter((topic) => !memory.has(topic))));
  for (const topic of COMPANY_TOPICS) {
    const file = memory.get(topic);
    if (file === undefined) continue;
    const path = `${FOLDER}/${topicPath(topic)}`;
    for (const fact of topicLineFacts(topic, file.facts, agents, KNOWN_KINDS)) {
      const shown = oneLine(fact.text);
      // A founder line gets no fix to copy: the founder decides how it changes (decision 761,
      // principle 4). Codex rewrote one after the plain note and kept the founder as its source.
      if (fact.origin === "founder") {
        report.founderProblem(
          topic === "quality" ? d.founderQuality(path, shown) : d.founderLesson(path, shown),
        );
        continue;
      }
      report.problem(
        topic === "quality"
          ? d.unscopedQuality(path, shown)
          : d.unscopedLesson(path, shown, example),
      );
    }
  }
}

/**
 * Whether Claude Code sees the upstairs rules: a CLAUDE.md (root, else
 * `.claude/`) needs the import line, which team apply adds. Without one,
 * Claude Code reads AGENTS.md itself unless a CLAUDE.local.md is there,
 * which upstairs never writes.
 */
async function checkClaudeImport(root: string, report: Report): Promise<void> {
  const d = copy.doctor;
  const state = await claudeImport(root);
  if (state.kind === "imports") report.ok(d.imports(state.path));
  else if (state.kind === "lacks") report.problem(d.noImport(state.path));
  else if (state.kind === "leftAlone") report.note(copy.leftAlone(state.path));
  else {
    const local = await localImport(root);
    if (local === "imports") report.ok(d.imports(CLAUDE_LOCAL_FILE));
    else if (local === "lacks") report.problem(d.localOnly);
    else if (local === "leftAlone") report.note(copy.leftAlone(CLAUDE_LOCAL_FILE));
  }
}

/** Compares every generated file with what `generate` would write. */
async function checkGenerated(
  root: string,
  expected: Expected,
  claude: boolean,
  report: Report,
): Promise<void> {
  const d = copy.doctor;
  try {
    const current = await readAgentsSection(root);
    if (current.kind === "absent") report.problem(d.missing(AGENTS_FILE));
    // generate cannot write there, so the founder's agents never see the section.
    else if (current.kind === "link") report.problem(d.agentsLink);
    else if (current.kind === "folder") report.problem(d.agentsFolder);
    else if (current.section === undefined) report.problem(d.noSection);
    else if (isSectionCurrent(current.section, expected.section)) report.ok(AGENTS_FILE);
    else report.problem(d.stale(AGENTS_FILE));
  } catch (error) {
    if (!(error instanceof GeneratedFileError)) throw error;
    report.problem(error.message);
  }

  if (!claude) return;
  await checkClaudeImport(root, report);
  if (expected.folder === undefined) return;
  const plan = await planSubagents(root, expected.subagents);
  if (plan.blocked !== undefined) report.note(copy.leftAlone(plan.blocked));
  for (const step of plan.steps) {
    if (step.action === "create") report.problem(d.missing(step.path));
    else if (step.action === "update") report.problem(d.stale(step.path));
    else if (step.action === "unchanged") report.ok(step.path);
    else if (step.action === "skip") report.note(copy.leftAlone(step.path));
    else report.problem(d.orphan(step.path));
  }
}

/**
 * Checks each skill in `.agents/skills`, and in `.claude/skills` too when
 * Claude Code is detected, by the same rules. A skill counts as installed
 * when `<dir>/<name>/SKILL.md` is there, whoever wrote it; a folder upstairs
 * did not write is information then. A folder upstairs did not write and
 * that has no SKILL.md is a problem: upstairs cannot install the skill there.
 * A symlink or a non-folder on the way is one problem per path, however many
 * skills it blocks. A skill upstairs does not ship yet is information, once,
 * when no folder has it.
 */
async function checkSkills(
  root: string,
  expected: Expected,
  claude: boolean,
  report: Report,
): Promise<void> {
  const d = copy.doctor;
  const shipped = new Set(await shippedSkills());
  const dirs: SkillDir[] = claude ? [AGENTS_SKILLS, CLAUDE_SKILLS] : [AGENTS_SKILLS];
  const blocked = new Set<string>();
  for (const name of expected.skills) {
    const shown = oneLine(name);
    let missing = 0;
    for (const dir of dirs) {
      const state = await skillState(root, name, dir);
      if (state.kind === "installed" && state.owned) report.ok(d.skill(shown, dir));
      // A skill `upstairs skills import` wrote counts as installed. checkImports gives the
      // line of its folder in .agents/skills (ok or changed); its copy in .claude/skills is ok.
      else if (state.kind === "installed" && (await isImportOf(root, dir, name))) {
        if (dir !== AGENTS_SKILLS) report.ok(d.skill(shown, dir));
      } else if (state.kind === "installed") report.note(copy.leftAlone(d.skill(shown, dir)));
      else if (state.kind === "theirs") report.problem(d.notOwnedNoSkill(shown, dir));
      else if (state.kind === "blocked") {
        if (!blocked.has(state.path)) {
          blocked.add(state.path);
          const path = oneLine(state.path);
          report.problem(state.link ? d.skillsLink(path) : d.skillsNotAFolder(path));
        }
        missing += 1;
      } else if (shipped.has(name)) report.problem(d.notInstalled(shown, dir));
      else missing += 1;
    }
    if (missing === dirs.length && !shipped.has(name)) report.note(d.notShipped(shown));
  }
}

/** Whether `<root>/<dir>/<name>` holds the record of an import of the skill `name`. */
async function isImportOf(root: string, dir: SkillDir, name: string): Promise<boolean> {
  const record = await readImportRecord(join(root, dir, name));
  return typeof record === "object" && record.skill === name;
}

/** Whether the skill folder's files are still the ones `record` checked, under today's rules. */
async function unchangedSince(
  folder: string,
  name: string,
  record: ImportRecord,
): Promise<boolean> {
  if (record.checkVersion < CHECK_VERSION) return false;
  // The record is no part of the skill, so it is left out of the re-read and the hash.
  const read = await readSkillFolder(folder, { skip: [IMPORT_RECORD] });
  if (!read.ok) return false;
  if (checkSkill({ folder: name, files: read.files }).hash !== record.hash) return false;
  // The check does not read a media file, so its bytes are compared with the record's hash.
  let media: MediaDigest[];
  try {
    media = await digestMedia(folder, read.files);
  } catch (error) {
    if (error instanceof Stop) return false;
    throw error;
  }
  return JSON.stringify(media) === JSON.stringify(record.media);
}

/**
 * Re-checks each skill `upstairs skills import` wrote into `.agents/skills` (a folder with the
 * import record): `changed` when its files differ from the ones it was checked with, it can no
 * longer be read, or the rules are newer than its check; a record that does not read is a
 * problem too. A link or a file on the way to `.agents/skills` is checkSkills' problem.
 */
async function checkImports(root: string, report: Report): Promise<void> {
  const d = copy.doctor;
  if ((await blockedAt(root, AGENTS_SKILLS.split("/"), "dir")) !== undefined) return;
  let names: string[];
  try {
    names = (await readdir(join(root, AGENTS_SKILLS))).sort();
  } catch (error) {
    if (hasCode(error, "ENOENT", "ENOTDIR")) return;
    throw error;
  }
  for (const name of names) {
    const folder = join(root, AGENTS_SKILLS, name);
    if ((await kindOf(folder)) !== "dir") continue;
    const record = await readImportRecord(folder);
    if (record === undefined) continue;
    const shown = oneLine(name);
    if (record === "unreadable" || record.skill !== name) report.problem(d.importUnreadable(shown));
    else if (await unchangedSince(folder, name, record)) report.ok(d.importedSkill(shown));
    else report.problem(d.importChanged(shown));
  }
}

/**
 * `upstairs doctor`: checks the Node version, the project root, the files in
 * `upstairs/` (`validateFolder`), every generated file against what
 * `generate` would write, the skills the agents name, and each imported skill
 * against its check. Prints one line per
 * check, `ok` or the problem with its fix, and writes nothing. Returns 0 when
 * every check passes, 1 otherwise.
 */
export async function doctor(args: string[], io: Io): Promise<number> {
  const done = noArguments("doctor", copy.doctor.usage, args, io);
  if (done !== undefined) return done;
  const report = new Report(io);
  checkNode(io, report);
  report.ok(copy.doctor.version(CLI_VERSION));

  const root = await findRoot(io.cwd);
  if (root === undefined) {
    report.problem(copy.doctor.noRoot(resolve(io.cwd)));
    return report.done();
  }
  report.ok(copy.doctor.root(root));
  const folder = await folderProblem(root);
  if (folder !== undefined) {
    report.problem(
      folder.kind === "absent" ? copy.doctor.noFolder(root) : copy.doctor.notAFolder(folder.path),
    );
    return report.done();
  }

  let found: Issue[];
  try {
    found = await validateFolder(root);
  } catch (error) {
    if (!(error instanceof FolderFormatTooNew)) throw error;
    report.problem(copy.formatTooNew);
    return report.done();
  }
  report.ok(copy.doctor.format(FOLDER_FORMAT));
  await checkFiles(root, found, report);
  await checkLock(root, io, report);
  await checkSchedules(root, report);
  await checkUnknownFields(report, root);
  await checkTopics(root, report);
  let expected: Expected;
  try {
    expected = await expectedFiles(root);
  } catch (error) {
    if (!(error instanceof FolderIssuesError)) throw error;
    // generate refuses this folder, so there is nothing to compare yet.
    report.note(copy.doctor.notChecked);
    return report.done();
  }
  const claude = await isClaudeCode(root);
  await checkGenerated(root, expected, claude, report);
  await checkSkills(root, expected, claude, report);
  await checkImports(root, report);
  return report.done();
}
