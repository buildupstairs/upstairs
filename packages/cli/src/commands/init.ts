import { mkdir } from "node:fs/promises";
import { FOLDER } from "@upstairs/core";
import { copy } from "../copy.ts";
import {
  FolderIssuesError,
  GeneratedFileError,
  generate,
  printImported,
  type GenerateResult,
} from "../generate.ts";
import type { Io } from "../io.ts";
import { initFrom, looksLikeCodeOrZip } from "./init-from.ts";
import { GITIGNORE, ignoreSyncState, README, setupProject, writeReadme } from "./setup.ts";
import { inGit } from "../root.ts";
import { printSetup } from "../tools.ts";
import { SETUP_PATH, writeSetup } from "../setup-import.ts";

function usageError(args: string[], io: Io): number | undefined {
  const [arg] = args;
  if (arg === undefined) return undefined;
  // `npx upstairs init abc123`: the code is the founder's secret, so the hint
  // does not echo it, and nothing is fetched or read.
  if (!arg.startsWith("-") && looksLikeCodeOrZip(arg)) {
    io.err(copy.initFrom.missingFrom);
    return 2;
  }
  io.err(arg.startsWith("-") ? copy.unknownOption(arg) : copy.unexpectedArgument("init", arg));
  io.err(copy.usage);
  return 2;
}

/**
 * `upstairs init`: sets up a project for the interview. Creates `upstairs/`
 * with a README, installs the setup skills, writes the `AGENTS.md` section
 * in its setup state and leaves `.upstairs/` out of git (call 355). Refuses a project that has `upstairs/company.md`, and an
 * `upstairs` that is a file, a symlink or a checkout of its own. Running it
 * again before the interview gives the same files.
 *
 * `upstairs init --from <code|file.zip>` takes the web interview's result
 * instead (see `init-from.ts`).
 */
export async function init(args: string[], io: Io): Promise<number> {
  const [first] = args;
  if (first === "--from" || first?.startsWith("--from=")) return initFrom(args, io);
  const usage = usageError(args, io);
  if (usage !== undefined) return usage;

  const project = await setupProject(io);
  if (typeof project === "number") return project;
  const { root, folder } = project;

  // generate checks upstairs/ and AGENTS.md before it writes, so on an error
  // nothing is written, and upstairs/ is created only after it succeeds.
  let result: GenerateResult;
  try {
    result = await generate(root, io);
  } catch (error) {
    if (error instanceof FolderIssuesError) {
      io.err(error.message);
      for (const issue of error.issues) io.err(copy.issue(issue.path, issue.message));
      return 1;
    }
    if (error instanceof GeneratedFileError) {
      io.err(error.message);
      return 1;
    }
    throw error;
  }

  await mkdir(folder, { recursive: true });
  const written = (await writeReadme(folder)) ? [`${FOLDER}/${README}`] : [];
  written.push(...result.written);
  if (await ignoreSyncState(root)) written.push(GITIGNORE);
  // The founder's existing setup, listed after the two writes above and read only (week-2 Task 2).
  const setup = await writeSetup(root, io);
  if (setup.kind === "wrote") written.push(SETUP_PATH);

  for (const path of written) io.out(copy.init.wrote(path));
  if (setup.kind === "wrote" && setup.count > 0) io.out(copy.setupImport.listed(setup.count));
  if (setup.kind === "left") io.err(copy.leftAlone(setup.path));
  printImported(io, result);
  for (const path of result.skipped) io.err(copy.leftAlone(path));
  if (result.missingSkills.length > 0) {
    for (const name of result.missingSkills) io.err(copy.init.missingSkill(name));
    return 1;
  }
  io.out(copy.init.ready(root));
  await printSetup(root, io);
  io.out(copy.init.next);
  if (await inGit(root)) io.out(copy.init.offerWeek);
  return 0;
}
