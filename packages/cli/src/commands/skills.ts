import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import {
  FOLDER,
  appendDecision,
  checkSkill,
  inAppBundle,
  isMedia,
  isSlug,
  parseAgent,
  parseDecisions,
  renderAgent,
  renderDecisions,
  writeFolderFile,
  type Finding,
  type Issue,
  type RuleId,
  type SkillCheck,
  type SkillFile,
} from "@upstairs/core";
import { StoreError } from "@upstairs/core/store";
import { copy } from "../copy.ts";
import { deskRoot, isBusy, today, withFolderLock } from "../folder-write.ts";
import {
  FolderIssuesError,
  GeneratedFileError,
  generate,
  isClaudeCode,
  printImported,
  SETUP_SKILLS,
} from "../generate.ts";
import {
  IMPORT_RECORD,
  readImportRecord,
  renderImportRecord,
  type ImportRecord,
} from "../import-record.ts";
import type { Io } from "../io.ts";
import {
  Stop,
  copyMedia,
  digestMedia,
  readSkillFolder,
  type FolderFailure,
  type MediaDigest,
} from "../skill-folder.ts";
import {
  AGENTS_SKILLS,
  CLAUDE_SKILLS,
  SIDECAR,
  blockedAt,
  kindOf,
  shippedSkills,
  type SkillDir,
} from "../skills.ts";
import { syncAfterWrite } from "../sync/after-write.ts";
import { oneLine } from "../text.ts";

// `npx upstairs skills check <folder>` (plan P9): reads a skill folder the founder downloaded,
// runs the safety check on its files and prints the report. It needs no project folder and no
// sign-in, writes nothing, runs nothing from the skill and makes no network call.
//
// `npx upstairs skills import <folder> [--agent <slug>] [--accept]` (plan P9, Task 3): the same
// check, then a copy of the checked files into `.agents/skills/<name>/` (and `.claude/skills/`
// when Claude Code is detected) with a record of the check, the skill in the agent's list, and a
// founder decision when he accepted cautions. It works on Free with no account; a signed-in
// device syncs after, as `upstairs parked` does. It runs nothing from the skill.

type Parsed =
  | { sub: "help" }
  | { sub: "check"; folder: string }
  | { sub: "import"; folder: string; agent: string | undefined; accept: boolean };

/** The exit code for each verdict: a caution is 3, so a script can tell it from a refusal. */
const EXIT = { pass: 0, caution: 3, refuse: 1 } as const;

function usage(io: Io, message: string): number {
  io.err(message);
  io.err(copy.skills.usage);
  return 2;
}

function parseCheck(args: string[], io: Io): Parsed | number {
  const [first, extra] = args;
  if (first === "-h" || first === "--help") return { sub: "help" };
  if (first === undefined) return usage(io, copy.skills.needsFolder);
  if (first.startsWith("-")) return usage(io, copy.unknownOption(first));
  if (extra !== undefined) {
    return usage(
      io,
      extra.startsWith("-")
        ? copy.unknownOption(extra)
        : copy.unexpectedArgument("skills check", extra),
    );
  }
  return { sub: "check", folder: first };
}

function parseImport(args: string[], io: Io): Parsed | number {
  const s = copy.skills;
  let folder: string | undefined;
  let agent: string | undefined;
  let accept = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    if (arg === "-h" || arg === "--help") return { sub: "help" };
    if (arg === "--accept") {
      accept = true;
    } else if (arg === "--agent") {
      const value = args[i + 1];
      i += 1;
      if (value === undefined || value.startsWith("-")) return usage(io, s.needsAgent);
      if (!isSlug(value)) return usage(io, copy.team.notSlug(value));
      if (agent !== undefined) return usage(io, s.agentTwice);
      agent = value;
    } else if (arg.startsWith("-")) {
      return usage(io, copy.unknownOption(arg));
    } else if (folder !== undefined) {
      return usage(io, copy.unexpectedArgument("skills import", arg));
    } else {
      folder = arg;
    }
  }
  if (folder === undefined) return usage(io, s.needsImportFolder);
  return { sub: "import", folder, agent, accept };
}

function parseArgs(args: string[], io: Io): Parsed | number {
  const s = copy.skills;
  const [sub, ...rest] = args;
  if (sub === undefined) return usage(io, s.needsFolder);
  if (sub === "-h" || sub === "--help") return { sub: "help" };
  if (sub === "check") return parseCheck(rest, io);
  if (sub === "import") return parseImport(rest, io);
  return usage(io, sub.startsWith("-") ? copy.unknownOption(sub) : s.unknownSubcommand(sub));
}

/** Characters a shell reads as themselves; any other makes the folder need quotes. */
const SHELL_SAFE = /^[\w@%+=:,./~-]+$/;

/** The folder as a POSIX shell reads it back: as it is, or in single quotes. */
function shellWord(folder: string): string {
  return SHELL_SAFE.test(folder) ? folder : `'${folder.replace(/'/g, "'\\''")}'`;
}

/**
 * The lines `upstairs skills check` and `upstairs skills import` print for a check: the verdict
 * line, one line per finding, then for a caution the two lines that ask the founder and name his
 * command (principle 4), or for a refusal the refusal line. `name` is
 * the skill folder's base name, `folder` the folder as the founder named it, `agent` the agent
 * an import names, which the accept hint repeats. `accepted`: the founder accepted the cautions
 * already, so there is no hint. `files`: the folder's files, which the rename hint checks again
 * under the skill's own name. Every name and path is printed on one line without control
 * characters.
 */
export function renderReport(
  check: SkillCheck,
  source: {
    name: string;
    folder: string;
    agent?: string | undefined;
    accepted?: boolean;
    files?: SkillFile[];
  },
): string[] {
  const s = copy.skills;
  const name = oneLine(source.name);
  const misnamed = misnamedAs(check, source.name, source.files);
  const placeOf = (finding: Finding): string =>
    finding.file === "." ? s.folderPlace(name) : s.place(oneLine(finding.file), finding.line);
  const cautions = cautionsByRule(check.findings);
  const verdict =
    check.verdict === "pass"
      ? s.verdicts.pass
      : check.verdict === "caution"
        ? s.verdicts.caution(cautions.length)
        : misnamed !== null
          ? s.verdicts.misnamed
          : s.verdicts.refuse;
  const lines = [s.checked(name, verdict)];
  for (const finding of check.findings) {
    if (finding.level !== "danger") continue;
    lines.push(s.finding(s.levels.danger, placeOf(finding), findingSentence(finding, check)));
  }
  for (const group of cautions) {
    const [first] = group;
    if (first === undefined) continue;
    const place =
      group.length === 1
        ? placeOf(first)
        : s.places(group.length, group.slice(0, SHOWN_PLACES).map(placeOf));
    lines.push(s.finding(s.levels.caution, place, findingSentence(first, check)));
  }
  if (check.verdict === "caution" && source.accepted !== true) {
    const agent = source.agent === undefined ? "" : ` --agent ${source.agent}`;
    lines.push(s.acceptAsk, s.acceptHint(`${shellWord(oneLine(source.folder))}${agent}`));
  }
  if (check.verdict === "refuse") {
    lines.push(misnamed === null ? s.refuseHint : s.renameHint(oneLine(misnamed)));
  }
  return lines;
}

/** How many places a grouped caution line names. */
const SHOWN_PLACES = 3;

/**
 * The caution findings grouped by rule, in the order each rule first appears in the check, each
 * group in the check's order. A skill with hundreds of links gives one line, not hundreds, so the
 * report stays short enough for the founder to read before his OK (principle 1).
 */
function cautionsByRule(findings: readonly Finding[]): Finding[][] {
  const groups = new Map<RuleId, Finding[]>();
  for (const finding of findings) {
    if (finding.level !== "caution") continue;
    const group = groups.get(finding.rule);
    if (group === undefined) groups.set(finding.rule, [finding]);
    else group.push(finding);
  }
  return [...groups.values()];
}

/** The plain sentence of `rule`; unreadable_files names how many files the check could not read. */
function ruleSentence(rule: RuleId, check: SkillCheck): string {
  return rule === "unreadable_files"
    ? copy.skills.unreadableFiles(check.unreadable)
    : copy.skills.rules[rule];
}

/**
 * The sentence of one finding: `binary_file` at a line runs a media file, and a media file
 * outside an `.app` folder is `binary_file` only when its first bytes are not its format's; both
 * have their own sentence.
 */
function findingSentence(finding: Finding, check: SkillCheck): string {
  // At a line, binary_file is a line that runs a media file.
  if (finding.rule === "binary_file" && finding.line !== null) return copy.skills.runsMedia;
  if (finding.rule === "binary_file" && isMedia(finding.file) && !inAppBundle(finding.file)) {
    return copy.skills.notItsKind;
  }
  return ruleSentence(finding.rule, check);
}

/** The line for a folder the reader refused: `folder` as the founder named it. */
function problemLine(folder: string, read: FolderFailure): string {
  const shown = oneLine(folder);
  const path = read.path && oneLine(read.path);
  if (read.problem === "too_large") {
    return copy.skills.tooLarge(shown, read.limit, path, read.bytes);
  }
  return copy.skills.problems[read.problem](shown, path);
}

/** The longest name a skill may have (rules.ts). */
const SKILL_NAME_MAX = 64;

/**
 * The skill's own name when its only danger is a name in SKILL.md that is a good skill name but
 * not the folder's (a GitHub download adds `-main` to the folder), so renaming the folder fixes
 * it; otherwise null. The files are checked again under that name: when SKILL.md has another
 * fault too, such as no description, a rename alone would not fix it. Without the files, null.
 */
function misnamedAs(
  check: SkillCheck,
  folder: string,
  files: SkillFile[] | undefined,
): string | null {
  const dangers = new Set(check.findings.filter((f) => f.level === "danger").map((f) => f.rule));
  const name = check.name;
  if (dangers.size !== 1 || !dangers.has("invalid_skill") || name === null) return null;
  if (name === folder || !isSlug(name) || name.length > SKILL_NAME_MAX) return null;
  if (files === undefined) return null;
  const renamed = checkSkill({ folder: name, files });
  return renamed.findings.some((f) => f.rule === "invalid_skill") ? null : name;
}

async function check(folder: string, io: Io): Promise<number> {
  const read = await readSkillFolder(resolve(io.cwd, folder));
  if (!read.ok) {
    io.err(problemLine(folder, read));
    return 1;
  }
  const result = checkSkill({ folder: read.name, files: read.files });
  for (const line of renderReport(result, { name: read.name, folder, files: read.files })) {
    io.out(line);
  }
  return EXIT[result.verdict];
}

/** Files upstairs keeps in an imported skill folder for itself; a skill may not bring its own. */
const RESERVED = new Set([IMPORT_RECORD, SIDECAR].map((n) => n.toLowerCase()));

/**
 * The rule sentences of the accepted cautions, each rule once in the report's order, as the
 * founder decision names them: without the full stop, starting in lower case.
 */
function acceptedSentences(check: SkillCheck): string[] {
  const rules = [...new Set<RuleId>(check.findings.map((f) => f.rule))];
  return rules.map((rule) => {
    const sentence = ruleSentence(rule, check).replace(/\.$/, "");
    return sentence.charAt(0).toLowerCase() + sentence.slice(1);
  });
}

/** One skill folder the import writes: where, and whether it replaces an earlier import. */
type Target = { dir: SkillDir; replace: boolean };

/** What the import decided under the lock. */
type Outcome =
  | { kind: "refused"; line: string }
  | { kind: "issues"; issues: Issue[] }
  /**
   * `changed`: the import wrote a file in `upstairs/`, which a signed-in device syncs.
   * `agentChanged`: the agent's skill list got the skill, so its subagent file is out of date.
   */
  | { kind: "done"; agent: string | undefined; changed: boolean; agentChanged: boolean };

/**
 * Where the skill `name` goes: `.agents/skills/<name>/`, and `.claude/skills/<name>/` when
 * Claude Code is detected. A folder there must be absent or an earlier import of this skill (a
 * record that names it, and no curated sidecar); anything else is someone else's and refuses the
 * import, as does a link or a file on the way.
 */
async function targetsFor(root: string, name: string): Promise<Target[] | Outcome> {
  const dirs: SkillDir[] = (await isClaudeCode(root))
    ? [AGENTS_SKILLS, CLAUDE_SKILLS]
    : [AGENTS_SKILLS];
  const targets: Target[] = [];
  for (const dir of dirs) {
    const path = `${dir}/${name}`;
    const blocked = await blockedAt(root, path.split("/"), "dir");
    if (blocked !== undefined) {
      // A link or a file at the skill's own place is someone else's skill.
      if (blocked.path === path)
        return { kind: "refused", line: copy.skills.nameTaken(name, path) };
      return { kind: "refused", line: copy.skills.blocked(oneLine(blocked.path), blocked.link) };
    }
    const folder = join(root, dir, name);
    if ((await kindOf(folder)) === "absent") {
      targets.push({ dir, replace: false });
      continue;
    }
    const record = await readImportRecord(folder);
    const earlier =
      record !== undefined &&
      record !== "unreadable" &&
      record.skill === name &&
      (await kindOf(join(folder, SIDECAR))) === "absent";
    if (!earlier) return { kind: "refused", line: copy.skills.nameTaken(name, path) };
    targets.push({ dir, replace: true });
  }
  return targets;
}

/** A file in `upstairs/` as its text, `undefined` when absent, or the issue of a link or folder. */
async function readOwn(root: string, rel: string): Promise<string | undefined | Issue> {
  const path = join(root, FOLDER, rel);
  const kind = await kindOf(path);
  if (kind === "absent") return undefined;
  if (kind !== "file") return { path: `${FOLDER}/${rel}`, message: copy.team.notAFile };
  return readFile(path, "utf8");
}

const isIssue = (value: string | undefined | Issue): value is Issue => typeof value === "object";

/** A skill folder this run put in place, and where the earlier import it replaced waits. */
type Placed = { place: string; old: string | undefined };

/**
 * Writes the checked files and the record into a new folder next to `<root>/<dir>/<name>`, then
 * moves it into place, so the skill's folder is never half written. An earlier import of the
 * skill is moved aside, not deleted: `dropReplaced` deletes it once the whole import landed, and
 * `undoPlaced` puts it back when a later step fails. Text files are written from the text the
 * check read, never read from the source again, so the copy is exactly what was checked. A media
 * file, which the check does not read, is copied from `source` byte for byte, and must still
 * hash to the record's `media` (call 532).
 */
async function placeSkill(
  root: string,
  target: Target,
  plan: { name: string; source: string; files: SkillFile[]; media: MediaDigest[] },
  record: string,
): Promise<Placed> {
  const { name, files } = plan;
  const media = new Map(plan.media.map((digest) => [digest.path, digest]));
  const parent = join(root, target.dir);
  await mkdir(parent, { recursive: true });
  const tag = `${process.pid}-${randomBytes(4).toString("hex")}`;
  const temp = join(parent, `.${name}.import-${tag}`);
  const place = join(parent, name);
  await mkdir(temp);
  let old: string | undefined;
  try {
    for (const file of files) {
      const path = join(temp, ...file.path.split("/"));
      const digest = media.get(file.path);
      if (file.text === null && digest === undefined) throw new Error(`${file.path} is not text`);
      await mkdir(dirname(path), { recursive: true });
      if (digest !== undefined) await copyMedia(plan.source, digest, path);
      else if (file.text !== null) await writeFile(path, file.text, { flag: "wx" });
    }
    await writeFile(join(temp, IMPORT_RECORD), record, { flag: "wx" });
    if (target.replace) {
      old = join(parent, `.${name}.replaced-${tag}`);
      await rename(place, old);
    }
    await rename(temp, place);
    return { place, old };
  } catch (error) {
    await rm(temp, { recursive: true, force: true });
    // The earlier import comes back to its place when the new one did not get there.
    if (old !== undefined && (await kindOf(place)) === "absent") await rename(old, place);
    throw error;
  }
}

/**
 * Takes back the skill folders this run placed, the last first: the new folder goes, and the
 * earlier import it replaced comes back. Best effort: a step that fails does not stop the others.
 */
async function undoPlaced(placed: Placed[]): Promise<void> {
  for (const { place, old } of [...placed].reverse()) {
    try {
      await rm(place, { recursive: true, force: true });
      if (old !== undefined) await rename(old, place);
    } catch {
      // The original failure is the one the founder sees.
    }
  }
}

/**
 * Deletes the earlier imports the placed folders replaced, once the whole import landed. Best
 * effort: the import stands, and a folder left over is hidden and holds only the old copy.
 */
async function dropReplaced(placed: Placed[]): Promise<void> {
  for (const { old } of placed) {
    if (old === undefined) continue;
    try {
      await rm(old, { recursive: true, force: true });
    } catch {
      // Nothing to take back: the new import is in place.
    }
  }
}

/** Writes `text` to `upstairs/<rel>`, or deletes the file when `text` is undefined. */
async function restoreOwn(root: string, rel: string, text: string | undefined): Promise<void> {
  if (text !== undefined) await writeFolderFile(root, rel, text);
  else await rm(join(root, FOLDER, rel), { force: true });
}

type ImportPlan = {
  name: string;
  /** The source folder, resolved: the media files are copied from it. */
  source: string;
  agent: string | undefined;
  check: SkillCheck;
  files: SkillFile[];
  /** The size and SHA-256 of each media file, read once before the lock. */
  media: MediaDigest[];
  accepted: boolean;
};

/**
 * Steps 4 to 6 of the import, under the folder's lock: the skill's places, the agent, the
 * decision, then the writes. Every file it changes in `upstairs/` is read under the lock and
 * read once more right before the first write; a file someone changed without the lock refuses
 * the import as busy, so no change is lost.
 */
async function importLocked(root: string, io: Io, plan: ImportPlan): Promise<Outcome> {
  const { name, agent } = plan;
  const targets = await targetsFor(root, name);
  if (!Array.isArray(targets)) return targets;

  let agentText: string | undefined;
  let decisionsText: string | undefined;
  const read = new Map<string, string | undefined>();
  let agentName: string | undefined;
  if (agent !== undefined) {
    const rel = `agents/${agent}.md`;
    const text = await readOwn(root, rel);
    if (text === undefined) return { kind: "refused", line: copy.skills.noAgent(agent) };
    if (isIssue(text)) return { kind: "issues", issues: [text] };
    const parsed = parseAgent(text, `${FOLDER}/${rel}`);
    if (!parsed.ok) return { kind: "issues", issues: parsed.issues };
    agentName = parsed.value.name;
    read.set(rel, text);
    if (!parsed.value.skills.includes(name)) {
      agentText = renderAgent({ ...parsed.value, skills: [...parsed.value.skills, name] });
    }
  }
  if (plan.accepted) {
    const rel = "decisions.md";
    const text = await readOwn(root, rel);
    if (isIssue(text)) return { kind: "issues", issues: [text] };
    const log = text === undefined ? undefined : parseDecisions(text, `${FOLDER}/${rel}`);
    if (log !== undefined && !log.ok) return { kind: "issues", issues: log.issues };
    const appended = appendDecision(log?.value ?? [], {
      date: today(io),
      origin: "founder",
      source: "upstairs skills import",
      text: copy.skills.acceptedDecision(name, acceptedSentences(plan.check)),
    });
    if (!appended.ok) return { kind: "issues", issues: appended.issues };
    read.set(rel, text);
    decisionsText = renderDecisions(appended.value);
  }

  const record: ImportRecord = {
    skill: name,
    source: name,
    checkedAt: io.now().toISOString(),
    checkVersion: plan.check.version,
    hash: plan.check.hash,
    verdict: plan.check.verdict === "caution" ? "caution" : "pass",
    findings: plan.check.findings,
    accepted: plan.accepted,
    media: plan.media,
  };
  const recordText = renderImportRecord(record);

  for (const [rel, text] of read) {
    const now = await readOwn(root, rel);
    if (isIssue(now) || now !== text) throw new StoreError("busy", copy.busy, `${FOLDER}/${rel}`);
  }
  // The founder's decision first, so a record of accepted cautions is never on disk without
  // it; then the skill's folders; the agent last, so it never lists a skill that is not there.
  // A step that fails takes back every step before it: the import lands whole or not at all.
  const agentRel = agent === undefined ? undefined : `agents/${agent}.md`;
  const written: string[] = [];
  const placed: Placed[] = [];
  try {
    if (decisionsText !== undefined) {
      written.push("decisions.md");
      await writeFolderFile(root, "decisions.md", decisionsText);
    }
    for (const target of targets) {
      placed.push(await placeSkill(root, target, plan, recordText));
    }
    if (agentRel !== undefined && agentText !== undefined) {
      written.push(agentRel);
      await writeFolderFile(root, agentRel, agentText);
    }
  } catch (error) {
    await undoPlaced(placed);
    for (const rel of written.reverse()) {
      try {
        await restoreOwn(root, rel, read.get(rel));
      } catch {
        // The original failure is the one the founder sees.
      }
    }
    throw error;
  }
  await dropReplaced(placed);
  return {
    kind: "done",
    agent: agentName,
    changed: written.length > 0,
    agentChanged: agentText !== undefined,
  };
}

/** `upstairs skills import`: steps 1 to 7 of plan P9's Task 3, in that order. */
async function importSkill(parsed: Extract<Parsed, { sub: "import" }>, io: Io): Promise<number> {
  const s = copy.skills;
  // 1. Read and check; a folder problem or a refusal writes nothing.
  const source = resolve(io.cwd, parsed.folder);
  const read = await readSkillFolder(source);
  if (!read.ok) {
    io.err(problemLine(parsed.folder, read));
    return 1;
  }
  const result = checkSkill({ folder: read.name, files: read.files });
  const accepted = result.verdict === "caution" && parsed.accept;
  const report = renderReport(result, {
    name: read.name,
    folder: parsed.folder,
    agent: parsed.agent,
    accepted,
    files: read.files,
  });
  for (const line of report) io.out(line);
  if (result.verdict === "refuse") return 1;
  // 2. A caution needs the founder's --accept.
  if (result.verdict === "caution" && !accepted) return 3;

  // The check's invalid_skill made the name the folder's slug; a Windows device name is not one.
  const name = read.name;
  if (!isSlug(name)) {
    io.err(s.badName(oneLine(name)));
    return 1;
  }
  const reserved = read.files.find((f) => RESERVED.has(f.path.toLowerCase()));
  if (reserved !== undefined) {
    io.err(s.reservedFile(name, oneLine(reserved.path)));
    return 1;
  }
  // 3. The project root.
  const root = await deskRoot(io);
  if (typeof root === "number") return root;
  // The media files the check did not read: their size and hash, for the record and the copy.
  let media: MediaDigest[];
  try {
    media = await digestMedia(source, read.files);
  } catch (error) {
    if (!(error instanceof Stop)) throw error;
    io.err(problemLine(parsed.folder, error.failure));
    return 1;
  }
  // 4. A name Upstairs ships is never imported.
  const shipped = new Set([...SETUP_SKILLS, ...(await shippedSkills())]);
  if (shipped.has(name)) {
    io.err(s.nameTaken(name, null));
    return 1;
  }

  // 4 to 6 under the lock: the skill's places, the agent, the writes.
  let outcome: Outcome;
  try {
    outcome = await withFolderLock(root, () =>
      importLocked(root, io, {
        name,
        source,
        agent: parsed.agent,
        check: result,
        files: read.files,
        media,
        accepted,
      }),
    );
  } catch (error) {
    // A media file that changed after its hash: the import took back every step.
    if (error instanceof Stop) {
      io.err(problemLine(parsed.folder, error.failure));
      return 1;
    }
    if (!isBusy(error)) throw error;
    io.err(copy.busy);
    return 1;
  }
  if (outcome.kind === "refused") {
    io.err(outcome.line);
    return 1;
  }
  if (outcome.kind === "issues") {
    io.err(s.issues);
    for (const issue of outcome.issues) io.err(copy.issue(issue.path, oneLine(issue.message)));
    return 1;
  }
  // 7. What it did; then the sync of upstairs/ when this device is signed in.
  io.out(s.imported(name, outcome.agent === undefined ? undefined : oneLine(outcome.agent)));
  const code = outcome.agentChanged && (await isClaudeCode(root)) ? await regenerate(root, io) : 0;
  if (outcome.changed) await syncAfterWrite(root, io);
  return code;
}

/**
 * Runs the generators after `--agent` changed an agent in a Claude Code project, so the agent's
 * subagent file in `.claude/agents/` lists the skill, as `team accept` does, and prints what it
 * wrote. A folder or a generated file the generators refuse is its lines, the line that says the
 * skill is imported all the same, and exit 1; `team apply` finishes the generated files once the
 * problem is fixed.
 */
async function regenerate(root: string, io: Io): Promise<number> {
  let result;
  try {
    result = await generate(root, io);
  } catch (error) {
    if (error instanceof FolderIssuesError) {
      io.err(error.message);
      for (const issue of error.issues) io.err(copy.issue(issue.path, oneLine(issue.message)));
    } else if (error instanceof GeneratedFileError) {
      io.err(error.message);
    } else {
      throw error;
    }
    io.err(copy.skills.notRegenerated);
    return 1;
  }
  for (const path of result.written) io.out(copy.team.wrote(path));
  for (const path of result.removed) io.out(copy.team.deleted(path));
  printImported(io, result);
  for (const path of result.skipped) io.err(copy.leftAlone(path));
  for (const skill of result.missingSkills) io.err(copy.team.notShipped(oneLine(skill)));
  return 0;
}

/**
 * `upstairs skills check <folder>`: the safety check of a skill folder, before an import.
 * `upstairs skills import <folder> [--agent <slug>] [--accept]`: the check, then the import.
 */
export async function skills(args: string[], io: Io): Promise<number> {
  const parsed = parseArgs(args, io);
  if (typeof parsed === "number") return parsed;
  if (parsed.sub === "help") {
    io.out(copy.skills.usage);
    return 0;
  }
  if (parsed.sub === "import") return importSkill(parsed, io);
  return check(parsed.folder, io);
}
