import { resolve } from "node:path";
import { copy, plainIssue } from "../copy.ts";
import { FolderIssuesError, GeneratedFileError, generate, printImported } from "../generate.ts";
import type { Io } from "../io.ts";
import { findRoot } from "../root.ts";
import { syncProject, type SyncOutcome } from "../sync/engine.ts";
import { oneLine } from "../text.ts";
import { printable } from "../zip.ts";
import { boundFix, noArguments } from "./doctor.ts";
import { refuseCredentials } from "./login.ts";

// `npx upstairs sync` (Task A5, calls 350 to 358): syncs upstairs/ with the founder's Desk once,
// prints what moved and what conflicted, and runs team apply's generators when an agent
// changed. `upstairs mcp` runs the same sync (mcp-sync.ts).

/** A company's name in a line: one line, without control characters. */
export function shownName(name: string | undefined): string | undefined {
  return name === undefined ? undefined : printable(oneLine(name));
}

/**
 * The line a sync that did not go through prints, one per outcome, so `upstairs mcp` can log it
 * as one line too. Undefined for the outcomes that went through and those with their own lines.
 */
export function failureLine(outcome: SyncOutcome): string | undefined {
  const s = copy.sync;
  switch (outcome.kind) {
    case "bad_url":
      return copy.login.badUrl;
    case "signed_out":
      return s.signedOut(outcome.host);
    case "no_folder":
      return copy.team.noFolder;
    case "not_a_folder":
      return copy.team.notAFolder("upstairs");
    case "state_linked":
      return s.stateLinked;
    case "no_company":
      return s.noCompany;
    case "other_company":
      return s.otherCompany(shownName(outcome.desk));
    case "other_name":
      return s.otherName(shownName(outcome.file) ?? "", shownName(outcome.desk) ?? "");
    case "other_server":
      return s.otherServer(outcome.from, outcome.host);
    case "owner_unknown":
      return s.ownerUnknown;
    case "no_name":
      return outcome.missing === "file" ? s.noFileName : s.noDeskName;
    case "which_company":
      return s.whichCompany(outcome.count);
    case "never_synced":
      return s.neverSynced;
    case "offline":
      return s.offline(outcome.host);
    case "unauthorized":
      return s.unauthorized(outcome.host);
    case "not_open":
      return s.notOpen;
    case "stale":
      return s.stale;
    case "lost":
      return outcome.taken ? s.lostNotes(outcome.unwritten) : s.lost;
    case "partial": {
      const line = failureLine(outcome.failure);
      return line === undefined ? undefined : s.partial(line);
    }
    case "try_again":
      return s.tryAgain;
    case "too_many":
      return s.tooMany;
    case "too_large":
      return s.tooLarge;
    case "refused":
      if (outcome.detail !== undefined && outcome.code === "over_cloud_agents") {
        return s.overCloudAgents(oneLine(outcome.detail));
      }
      if (outcome.detail !== undefined && outcome.code === "over_credit") {
        return s.overCredit(oneLine(outcome.detail));
      }
      return s.refused(
        oneLine(outcome.code),
        outcome.detail === undefined ? undefined : oneLine(outcome.detail),
      );
    case "status":
      return s.status(outcome.host, outcome.status);
    case "bad_answer":
      return s.badAnswer(outcome.host);
    case "busy":
      return s.busy;
    case "issues":
      return s.issues;
    case "bounds":
      return s.overBounds;
    case "credentials":
    case "imported":
    case "synced":
      return undefined;
  }
}

/** Runs team apply's generators after the company, plan, team or decisions changed; false when they could not run. */
export async function regenerateAfterSync(root: string, io: Io, quiet: boolean): Promise<boolean> {
  let result;
  try {
    result = await generate(root, io);
  } catch (error) {
    if (error instanceof FolderIssuesError || error instanceof GeneratedFileError) return false;
    throw error;
  }
  if (quiet) return true;
  for (const path of result.written) io.out(copy.team.wrote(path));
  for (const path of result.removed) io.out(copy.team.deleted(path));
  printImported(io, result);
  for (const path of result.skipped) io.err(copy.leftAlone(path));
  for (const skill of result.missingSkills) io.err(copy.team.notShipped(skill));
  return true;
}

export async function sync(args: string[], io: Io): Promise<number> {
  const done = noArguments("sync", copy.sync.usage, args, io);
  if (done !== undefined) return done;
  const root = (await findRoot(io.cwd)) ?? resolve(io.cwd);
  return report(root, await syncProject(root, io), io);
}

/** Prints a sync's outcome and returns its exit code. */
async function report(root: string, outcome: SyncOutcome, io: Io): Promise<number> {
  const s = copy.sync;
  switch (outcome.kind) {
    case "partial": {
      // What the finished earlier round wrote, then why the rest stopped.
      const d = outcome.done;
      io.out(d.kind === "imported" ? s.finishedImport : s.finishedFirst(d.sent, d.received));
      if (d.kind === "synced" && d.notes > 0) io.out(s.conflicted(d.notes));
      if (d.kind === "synced" && d.generatedStale) await regenerateAfterSync(root, io, false);
      io.err(s.restStopped);
      const code = await report(root, outcome.failure, io);
      return code === 0 ? 1 : code;
    }
    case "imported":
      io.out(
        outcome.company === undefined
          ? s.importedNoName
          : s.imported(printable(oneLine(outcome.company))),
      );
      return 0;
    case "synced": {
      io.out(
        outcome.sent === 0 && outcome.received === 0
          ? s.inStep
          : s.synced(outcome.sent, outcome.received),
      );
      if (outcome.notes > 0) io.out(s.conflicted(outcome.notes));
      if (outcome.generatedStale && !(await regenerateAfterSync(root, io, false))) {
        io.err(s.generatedFailed);
        return 1;
      }
      return 0;
    }
    case "credentials":
      return refuseCredentials(io, outcome.read);
    case "issues":
      io.err(outcome.unwritten === undefined ? s.issues : s.issuesAfter(outcome.unwritten));
      for (const issue of outcome.issues)
        io.err(copy.issue(issue.path, plainIssue(oneLine(issue.message))));
      return 1;
    case "bounds":
      io.err(s.overBounds);
      for (const issue of outcome.issues) io.err(boundFix(issue));
      return 1;
    default: {
      const line = failureLine(outcome);
      if (line !== undefined) io.err(line);
      return outcome.kind === "bad_url" ? 2 : 1;
    }
  }
}
