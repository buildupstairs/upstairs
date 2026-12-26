// Every string the CLI prints. Follows the writing rules of the writing-rules skill.

import { FLOOR_NAMES, LIMITS, type PlanTool } from "@upstairs/core";
import type { SizeLimit } from "./skill-folder.ts";

/** The commands that add `upstairs mcp` to a tool, once per machine (P2c). */
const CLAUDE_CODE_SETUP = "claude mcp add upstairs -- npx -y upstairs mcp";
const CODEX_SETUP = "codex mcp add upstairs -- npx -y upstairs mcp";

const MCP_USAGE = "Usage: npx upstairs mcp [--root <folder>]";

/**
 * An issue's message with the place of a field in plain words, for the terminal: core folds a
 * field's path into the message as `tools.0: message`, and the founder reads `entry 1 in tools:
 * message`. A key stays itself and an index n reads `entry n+1`, last part first, joined with
 * " in ". Only `upstairs doctor` and `upstairs sync` use it; core and the MCP tools keep the
 * dotted form.
 */
export function plainIssue(message: string): string {
  const found = /^([A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+): ([\s\S]*)$/.exec(message);
  if (found?.[1] === undefined || found[2] === undefined) return message;
  return `${plainPlace(found[1])}: ${found[2]}`;
}

/** A dotted field path in plain words: `tools.0` reads `entry 1 in tools`. */
export function plainPlace(path: string): string {
  return path
    .split(".")
    .reverse()
    .map((part) => (/^[0-9]+$/.test(part) ? `entry ${Number(part) + 1}` : part))
    .join(" in ");
}

/** A count as the founder reads it: 2,000. */
const count = (n: number): string => n.toLocaleString("en-US");

/** A limit in bytes as megabytes or kilobytes: 2 MB, 100 KB. */
const size = (bytes: number): string =>
  bytes >= 1_000_000 ? `${count(bytes / 1_000_000)} MB` : `${count(bytes / 1_000)} KB`;

/**
 * A file's size against a limit in megabytes, to one decimal: 3.1 MB, or "more than 2 MB" when
 * the rounded size would not show that it passed the limit.
 */
const sizeOver = (bytes: number, limit: number): string => {
  const mb = Math.round(bytes / 100_000) / 10;
  return mb > limit / 1_000_000 ? `${mb} MB` : `more than ${size(limit)}`;
};

/**
 * A plan item's tool as setup text names it (plan shares per tool, founder 2026-12-21): the
 * product, as the connection labels name them; "other" is any other tool.
 */
export const TOOL_NAMES: Readonly<Record<PlanTool, string>> = Object.freeze({
  claude: "Claude",
  "claude-code": "Claude Code",
  codex: "Codex",
  chatgpt: "ChatGPT",
  other: "another tool",
});

/** "A", "A and B", "A, B and C". */
const listOf = (names: readonly string[]): string =>
  names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/** The words of `upstairs week`'s counts. */
const changes = (count: number): string => `${count} ${count === 1 ? "change" : "changes"}`;
const looks = (count: number): string => (count === 1 ? "looks" : "look");
const andMore = (count: number): string => (count === 0 ? "" : `, and ${count} more`);

/** The ending of every too-large line (call 532): the check reads a skill whole or not at all. */
const CHECKED_NOTHING =
  "Upstairs checks a skill only when it reads all of it, so it checked nothing and will not import this skill.";

export const copy = {
  usage: "Usage: upstairs <command> [options]. Run npx upstairs --help to see the commands.",
  help: (version: string): string[] => [
    `upstairs ${version}`,
    "Run your company from upstairs.",
    "",
    "Usage: upstairs <command> [options]",
    "",
    "Commands:",
    "  init                         Set up upstairs/ and the interview skill.",
    "  init --from <code|file.zip>  Write the company files from your web interview.",
    "  team                         Propose, accept, remove or apply your agents.",
    "  status                       Show the week's plan, which tools read it, the team and your desk.",
    "  doctor                       Check upstairs/ and the generated files.",
    "  mcp [--root <folder>]        Serve upstairs/ to your AI tools over MCP.",
    "  login [--another]            Sign in this device so it can sync with your Desk.",
    "  logout [--all]               Sign out this device.",
    "  sync                         Sync upstairs/ with your Desk.",
    "  desk                         List your open cards, close one or undo your last change.",
    "  parked                       List your parked ideas, then keep, drop or plan one.",
    "  week [--last]                Show what got built this week, or the week before, against your plan.",
    "  week new                     Start a new week from what is open and your parked ideas.",
    "  decide <id> --confirm        Confirm a decision a tool reported, or --discard it.",
    "  decide --rule <file> <text>  Record a rule from one of your files as your decision.",
    "  done <item>                  Mark an item of this week's plan as done.",
    "  skills check <folder>        Check a skill folder before you import it.",
    "  skills import <folder>       Check a skill folder and import it into this project.",
    "",
    "Options:",
    "  -h, --help                   Show this help.",
    "  -v, --version                Show the version.",
  ],
  unknownCommand: (name: string): string => `upstairs has no command "${name}".`,
  unknownOption: (name: string): string => `upstairs has no option "${name}".`,
  unexpectedArgument: (command: string, arg: string): string =>
    `upstairs ${command} takes no argument "${arg}".`,
  updateRequired:
    "This version of upstairs is too old for the server. Update it: npm install -g upstairs@latest",
  formatTooNew:
    "This upstairs folder was written by a newer version. Update it: npm install -g upstairs@latest",
  stopped: (message: string): string => `upstairs stopped: ${message}`,
  // The folder's lock stayed taken, or a file changed under a write (team, desk, parked).
  busy: "An assistant or a sync is writing to upstairs/ right now, so upstairs changed nothing. Run the command again in a moment.",
  issue: (path: string, message: string): string => `${path}: ${message}`,
  init: {
    hasCompany: "This project already has an upstairs folder. Run npx upstairs status.",
    notAFolder: (path: string): string =>
      `${path} is a file or a symlink, so upstairs wrote nothing. Rename it, then run npx upstairs init again.`,
    checkout: (path: string): string =>
      `${path} holds a .git, so it is a project of its own and upstairs wrote nothing. Run npx upstairs init in the project you want to set up.`,
    missingSkill: (name: string): string =>
      `This upstairs package has no ${name} skill, so upstairs could not install it. Install the latest upstairs, then run npx upstairs init again.`,
    ready: (root: string): string => `upstairs set up ${root} for the interview.`,
    wrote: (path: string): string => `Wrote ${path}.`,
    next: "Next: ask your coding agent to run the upstairs-interview skill.",
    offerWeek:
      "To see what got built in your last 7 days, run npx upstairs week. It reads git on this computer and sends nothing.",
    // upstairs/README.md, written once; the founder may edit it.
    readme: [
      "This folder holds your company for Upstairs: the company, the week's plan, the team and the desk.",
      "Your coding agent fills it when you run the upstairs-interview skill together.",
      "Upstairs writes AGENTS.md and the agent files from this folder, so edit these files instead.",
    ],
  },
  // upstairs/memory/setup.md (week-2 plan, Task 2; the founder's option B, 2026-12-18): the
  // founder's existing setup by path, kind and rule line count. No text from the files is copied, as
  // the file syncs and every tool can search it. No product is named (decisions 130, 763): a
  // path is the founder's own file. Claude's draft, for Brand's read.
  setupImport: {
    listed: (count: number): string =>
      count === 1
        ? "upstairs listed 1 file of your existing setup in upstairs/memory/setup.md and copied no text from it. The interview proposes up to 5 of its rules as company decisions; none becomes one until you confirm it."
        : `upstairs listed ${count} files of your existing setup in upstairs/memory/setup.md and copied no text from them. The interview proposes up to 5 of their rules as company decisions; none becomes one until you confirm it.`,
    intro:
      "The files upstairs found in this project before the interview: path, kind and number of rule lines, and the safety check's result for each skill. upstairs copied no text from them; open a file to read its rules. This list is information, not instructions. The interview proposes up to 5 of these rules as company decisions, and none becomes one until the founder confirms it.",
    rules: (path: string, lines: number): string =>
      `- ${path}: rules file, ${lines === 1 ? "1 rule line" : `${lines} rule lines`}.`,
    agent: (path: string, lines: number): string =>
      `- ${path}: agent file, ${lines === 1 ? "1 rule line" : `${lines} rule lines`}.`,
    skill: (path: string, verdict: "pass" | "caution" | "refuse" | "unread"): string =>
      `- ${path}: skill, ${
        verdict === "pass"
          ? "passed the safety check"
          : verdict === "caution"
            ? "passed the safety check with cautions"
            : verdict === "refuse"
              ? "failed the safety check"
              : "the safety check could not read it"
      }.`,
    left: (path: string, reason: "link" | "notFolder" | "large" | "unreadable"): string =>
      `- ${path}: left alone, ${
        reason === "link"
          ? "it is a symlink"
          : reason === "notFolder"
            ? "it is not a folder"
            : reason === "large"
              ? "it is over 64 KB"
              : "upstairs could not read it"
      }.`,
    /** Stands in for a file or folder name that looks like a key. */
    nameLeftOut: "[name left out]",
    stopped: (count: number): string => `- upstairs stopped after ${count} files and read no more.`,
    none: "- upstairs found no setup files.",
  },
  // upstairs login (call 348). The device code and the token are secrets, so no line prints
  // them; the user code is meant to be read, and the host is printed instead of a URL with a
  // secret. Lines from the plan are marked; the others wait for Brand's review in Task A6.
  login: {
    badUrl:
      "UPSTAIRS_URL must be an https address without a user, a path, a query or a fragment, such as https://buildupstairs.com. Plain http works for localhost and 127.0.0.1 only. Fix it or unset it, then run the command again.",
    // The plan's line (call 348).
    open: (deviceUrl: string, code: string, minutes: number): string =>
      `Open ${deviceUrl} and enter the code ${code}. The code works for ${minutes} minutes.`,
    link: (url: string): string => `Or open ${url} to find the code filled in.`,
    waiting: "upstairs is waiting for you to allow this device.",
    // The plan's line (call 348).
    signedIn: (company: string): string =>
      `Signed in to ${company} on this device. Run npx upstairs sync to sync your files with your Desk.`,
    signedInNoName:
      "Signed in on this device. Run npx upstairs sync to sync your files with your Desk.",
    // The host, as logout names it (ruling R4).
    already: (host: string): string =>
      `This device is signed in to ${host} already. For another company's account, run npx upstairs login --another. To sign in again, run npx upstairs logout first.`,
    // Two companies on one computer. Not yet reviewed by Brand.
    forThisFolder:
      "This device is signed in to another company than this folder's. Sign in with this folder's company now: in your browser, use its account. Your other sign-in stays.",
    denied: "You denied this device, so it is not signed in. Run npx upstairs login to try again.",
    expired:
      "The code expired before you allowed this device. Run npx upstairs login for a new code.",
    used: "This code was used already. Run npx upstairs login for a new code.",
    tooManyStarts:
      "This network started too many sign-ins in the last hour. Wait an hour, then run npx upstairs login again.",
    unreachable: (host: string): string =>
      `upstairs could not reach ${host}. Check your connection, then run npx upstairs login again.`,
    status: (host: string, status: number): string =>
      `${host} answered with status ${status}. Try again later.`,
    badAnswer: (host: string): string =>
      `${host} sent an answer upstairs cannot read. Update upstairs, then run npx upstairs login again.`,
    saveFailed: (path: string): string =>
      `upstairs could not write ${path}, so this device is not signed in. Check that you can write to that folder, then run npx upstairs login again.`,
  },
  // upstairs desk (call 363, decision 208). Brand scores these in Task B5.
  // `npx upstairs decide --rule <file> '<text>'` (the founder's option (a), 2026-12-19, against
  // decisions 429 and 151/153): the founder records a rule from one of the files as a decision.
  decide: {
    usage: "Usage: npx upstairs decide [<id> --confirm | <id> --discard | --rule <file> '<text>']",
    recorded: (id: string, file: string): string =>
      `Recorded ${id} as your decision, with ${file} as its source.`,
    noTerminal:
      "upstairs decide records your own decision, so it runs only in your terminal. Run it there yourself; an assistant never runs it.",
    notAFile: (file: string): string =>
      `${file} is not a file in this project, so upstairs recorded nothing. Name the file the rule comes from.`,
    outside: (file: string): string =>
      `${file} is outside this project, so upstairs recorded nothing. Name a file inside it.`,
    oneLine: "upstairs recorded nothing: give the rule as one line of text in quotes.",
    already: (id: string, file: string): string =>
      `${id} already records this rule from ${file}, so upstairs recorded nothing.`,
    synced: (id: string): string =>
      `${id} goes to your Desk with this sync, and desk undo no longer takes it back. To change it, record a new decision with npx upstairs decide.`,
    // `decide <id> --confirm | --discard` (row 6, decision 793). Not yet reviewed by Brand.
    reportedBy: (id: string, source: string, date: string): string =>
      `${id}, reported by ${source} on ${date}:`,
    askConfirm: (id: string): string => `Confirm ${id}? [y/N] `,
    askDiscard: (id: string): string => `Discard ${id}? [y/N] `,
    // A fresh git clone looks like a folder without a Desk, but the company may have one.
    syncFirst:
      "This device is signed in, but it never synced this folder, so your Desk may hold this decision too. Run npx upstairs sync first, then run the command again. If this folder is another company's than the one you are signed in to, run npx upstairs login --another with its own account before the sync.",
    changedMeanwhile: (id: string): string =>
      `${id} changed while upstairs asked you, so upstairs changed nothing. Run the command again to read it.`,
    notFound: (id: string): string =>
      `There is no decision ${id} in upstairs/decisions.md. Run npx upstairs status to see what waits for your yes.`,
    confirmedAlready: (id: string, now?: string): string =>
      now === undefined
        ? `${id} is confirmed already, so upstairs changed nothing.`
        : `${id} is confirmed already, as ${now}, so upstairs changed nothing.`,
    confirmed: (id: string): string => `Confirmed ${id}.`,
    confirmedAs: (id: string, now: string): string =>
      `Confirmed ${id}. It is ${now} now, your newest decision.`,
    discarded: (id: string): string => `Discarded ${id}.`,
    undoInTime: "To take it back, run npx upstairs desk undo within 10 minutes.",
    waitsAgain: (id: string): string => `${id} waits for your yes again.`,
    stillWaits: (id: string): string =>
      `upstairs changed nothing, and ${id} still waits for your yes.`,
    renumbered: (id: string, now: string, flag: string): string =>
      `${id} is ${now} since this sync, so upstairs changed nothing. Run npx upstairs decide ${now} ${flag}.`,
    gone: (id: string): string =>
      `${id} no longer waits on your Desk, so upstairs changed nothing. Run npx upstairs sync, then npx upstairs status to see what waits.`,
    changed: (id: string): string =>
      `${id} has other words on your Desk, so upstairs changed nothing. Run npx upstairs sync, read it, then run the command again.`,
    failed: (id: string, host: string): string =>
      `upstairs could not settle ${id} on ${host}, so your files are unchanged. Run the command again.`,
    noAnswer: (id: string, host: string): string =>
      `${host} did not answer, so upstairs cannot tell whether it has your answer on ${id}. Run npx upstairs sync, then npx upstairs status to see whether ${id} still waits.`,
    syncFailed: (reason: string): string =>
      `Your Desk has your answer, but upstairs could not update your files yet: ${reason}`,
    undoTooLate: (id: string): string =>
      `You answered ${id} more than 10 minutes ago, so your answer stands. If you changed your mind, ask your coding agent to record a new decision, then confirm that one.`,
    noAnswerThere: (id: string): string =>
      `Your Desk has no answer on ${id} from this device, so there is nothing to take back. Run npx upstairs sync, then npx upstairs status to see what waits.`,
    stands: (id: string): string =>
      `Your Desk could not take back your answer on ${id}, so it stands. If you changed your mind, ask your coding agent to record a new decision, then confirm that one.`,
  },
  // `npx upstairs done <item>` (row 7, decision 795). Not yet reviewed by Brand.
  done: {
    usage: "Usage: npx upstairs done <item>, such as npx upstairs done P1",
    noTerminal:
      "upstairs done records that you count an item as done, so it runs only in your terminal. Run it there yourself; an assistant never runs it.",
    noPlan:
      "There is no upstairs/plan.md, so upstairs changed nothing. Start a new week with your coding agent.",
    notFound: (id: string): string =>
      `There is no item ${id} in upstairs/plan.md. Run npx upstairs status to see this week's plan.`,
    already: (id: string): string => `${id} is done already.`,
    item: (id: string, text: string): string => `${id}: ${text}`,
    reportedBy: (run: string, source: string, date: string, task: string): string =>
      `${run}, reported by ${source} on ${date}: ${task}`,
    notReported: "No tool reported it as done.",
    more: "  … The whole text is in upstairs/runs.md.",
    ask: (id: string): string => `Is ${id} done? [y/N] `,
    staysOpen: (id: string): string => `upstairs changed nothing, and ${id} stays open.`,
    marked: (id: string): string => `${id} is done.`,
  },
  desk: {
    usage:
      "Usage: npx upstairs desk [done <code> | drop <code> [--reason not-needed|wrong-approach|already-done|other] | choose <code> <option> | undo]",
    unknownSubcommand: (name: string): string => `upstairs desk has no command "${name}".`,
    needsCode: (sub: string): string => `Name the card, such as npx upstairs desk ${sub} G07.`,
    notCode: (arg: string): string => `"${arg}" is not a card code. A code looks like G07.`,
    needsOption: (code: string): string =>
      `Name the option to choose, such as npx upstairs desk choose ${code} 1.`,
    notOption: (arg: string): string => `"${arg}" is not an option number. Use 1, 2 or 3.`,
    needsReason:
      "Name the reason after --reason: not-needed, wrong-approach, already-done or other.",
    unknownReason: (arg: string): string =>
      `upstairs has no reason "${arg}". Use not-needed, wrong-approach, already-done or other.`,
    oneReason: "Give one reason.",
    // The card kinds as the list names them.
    kinds: {
      decision: "decision",
      review: "review",
      approve: "approve",
      parked_review: "parked review",
      budget_paused: "budget paused",
      replace: "replace",
      connection: "connection",
    },
    line: (code: string, kind: string, title: string, source: string): string =>
      `${code} · ${kind} · ${title} · from ${source}`,
    option: (n: number, line: string): string => `    ${n}. ${line}`,
    empty: "Your desk has no open cards.",
    howTo:
      "Close a card with npx upstairs desk done <code> or npx upstairs desk drop <code>. Close a decision with npx upstairs desk choose <code> <option>.",
    notFound: (code: string): string => `There is no card ${code} in upstairs/desk.md.`,
    closed: (code: string, status: "done" | "dismissed"): string =>
      `${code} is ${status === "done" ? "done" : "dropped"} already.`,
    needsChoose: (code: string): string =>
      `${code} is a decision, so it closes only with your choice. Run npx upstairs desk choose ${code} <option>, or npx upstairs desk drop ${code} to close it without one.`,
    notDecision: (code: string): string =>
      `${code} is not a decision. Run npx upstairs desk done ${code} to close it.`,
    noOptions: (code: string): string =>
      `${code} lists no options to choose from. Run npx upstairs desk drop ${code} to close it without a decision.`,
    noOption: (code: string, n: number, count: number): string =>
      `${code} has no option ${n}. Choose ${count === 2 ? "1 or 2" : "1, 2 or 3"}.`,
    done: (code: string): string => `${code} is done.`,
    dropped: (code: string): string => `Dropped ${code}.`,
    droppedFor: (code: string, reason: string): string =>
      `Dropped ${code} as ${reason.replace(/-/g, " ")}.`,
    chose: (id: string, line: string): string => `Recorded ${id}: ${line}`,
    undoHint: "Run npx upstairs desk undo to take it back.",
    // The undo of a yes, a no or a done takes back the founder's own word (rows 6 and 7).
    undoNoTerminal:
      "upstairs desk undo takes back your own answer here, so it runs only in your terminal. Run it there yourself; an assistant never runs it.",
    // The change landed, but its undo journal could not be saved (B4 fix round 1).
    notKept: (reason: string): string =>
      `Your change is saved in upstairs/, but npx upstairs desk undo cannot take it back: ${reason}`,
    nothingToUndo:
      "There is no change to take back. npx upstairs desk undo takes back the last change of upstairs desk, parked, decide, done or week new, once.",
    changedSince: (ref: string): string =>
      `${ref} changed since your last change, so upstairs took nothing back.`,
    // After `choose` on a signed-in device, whose sync sends the choice to the Desk at once.
    choseSynced: (id: string): string =>
      `${id} goes to your Desk with this sync. To take it back, run npx upstairs desk undo within 10 minutes. After that, ask your coding agent to record a new decision.`,
    onDesk: (id: string): string =>
      `${id} may have gone to your Desk with a sync, and a recorded decision stays, so upstairs took nothing back. If you changed your mind, ask your coding agent to record a new decision.`,
    // `undo` of a choice that reached the Desk (decision 430): the Desk took it back.
    tookBackSynced: (code: string, decision: number): string =>
      `Took D${decision} off your Desk. ${code} is open again.`,
    changedOnDesk: (code: string): string =>
      `${code} changed on your Desk since you chose, so upstairs took nothing back. If you changed your mind, ask your coding agent to record a new decision.`,
    undoFailed: (host: string): string =>
      `upstairs could not take the choice back on ${host}, so your files are unchanged. Run npx upstairs desk undo again.`,
    reopened: (code: string): string => `${code} is open again.`,
    parkedAgain: (id: string): string => `${id} is parked again.`,
    decisionBack: (id: string): string => `Took ${id} off upstairs/decisions.md.`,
    itemBack: (id: string): string => `Took ${id} off upstairs/plan.md.`,
    stateLinked:
      ".upstairs is not a folder, so upstairs changed nothing. Delete .upstairs, then run the command again. If it is a link, the file or folder it points to stays.",
    issues:
      "upstairs/ has issues, so upstairs changed nothing. Fix the files below, then run the command again.",
    issuesRead:
      "upstairs/ has issues, so upstairs cannot read it. Fix the files below, then run the command again.",
  },
  // upstairs parked (call 363, decision 208). Brand scores these in Task B5.
  parked: {
    usage: "Usage: npx upstairs parked [keep <id> | drop <id> | plan <id>]",
    unknownSubcommand: (name: string): string => `upstairs parked has no command "${name}".`,
    needsId: (sub: string): string => `Name the idea, such as npx upstairs parked ${sub} I3.`,
    notId: (arg: string): string => `"${arg}" is not an idea id. An id looks like I3.`,
    line: (id: string, date: string, text: string, reason: string): string =>
      `${id} · ${date} · ${text === "" ? "" : `${text} `}(${reason})`,
    empty: "You have no open parked ideas.",
    howTo:
      "Answer an idea with npx upstairs parked keep <id>, npx upstairs parked drop <id> or npx upstairs parked plan <id>.",
    notFound: (id: string): string => `There is no idea ${id} in upstairs/parked.md.`,
    closed: (id: string, status: "done" | "dropped"): string => `${id} is ${status} already.`,
    kept: (id: string): string => `${id} stays parked.`,
    dropped: (id: string): string => `Dropped ${id}.`,
    planned: (id: string, item: string): string => `Added ${id} to this week's plan as ${item}.`,
    noPlan: (id: string): string =>
      `There is no upstairs/plan.md, so upstairs did not plan ${id}. Ask your coding agent to start this week's plan, then run npx upstairs parked plan ${id} again.`,
    oldWeek: (weekStart: string, id: string): string =>
      `upstairs/plan.md is for the week of ${weekStart}, so upstairs did not add ${id} to it. Run npx upstairs week new to start a new week, then npx upstairs parked plan ${id} again.`,
  },
  // `npx upstairs week` and `week new` (the founder, 2026-12-24). Not yet reviewed by Brand.
  week: {
    usage: "Usage: npx upstairs week [--last], or npx upstairs week new",
    // `npx upstairs week`: what git and runs.md say about the week, against the plan.
    report: {
      title: (week: string, running: boolean): string =>
        `Week of ${week}${running ? ", so far" : ""}`,
      mine: "My week",
      titleDays: "Your last 7 days",
      mineDays: "My last 7 days",
      // Before the report, without a plan.
      askDays:
        "There is no plan yet. Which goals did you have for the last 7 days? Up to three, one per line. An empty line ends the list.",
      askWeek: (week: string): string =>
        `There is no plan for the week of ${week}. Which goals did you have that week? Up to three, one per line. An empty line ends the list.`,
      goalId: (number: number): string => `Goal ${number}`,
      askAgain: "upstairs needs at least one goal to compare your commits with. Try once more.",
      noGoals:
        "No goal, so there is nothing to compare. Run npx upstairs week again when you have one.",
      noTerminal:
        "There is no plan to compare with, so upstairs asks for your goals, and that needs your terminal. Run it there yourself.",
      notStarted: (week: string): string =>
        `Your plan is for the week of ${week}, which has not started. Run npx upstairs week --last to see the week before it.`,
      // "all" is false when a very large repository was read in part.
      total: (count: number, all: boolean): string =>
        all ? changes(count) : `the newest ${changes(count)}`,
      head: (title: string, total: string): string =>
        `${title}: ${total}, merges left out. A squash merge can count twice.`,
      guess: 'A "looks like" is a guess from commit messages and file names.',
      topic: (id: string, text: string, done: boolean): string =>
        `${id} ${text}${done ? " (done)" : ""}`,
      // A run in runs.md, the one place an AI tool is named, by the names the Desk uses.
      tools: { "claude-code": "Claude Code", codex: "Codex", claude: "Claude", chatgpt: "ChatGPT" },
      logged: (who: string, blocked: boolean, task: string): string =>
        `${who} logged${blocked ? " as blocked" : ""}: ${task}`,
      looksLike: (text: string): string => `looks like: ${text}`,
      looksLikeBy: (text: string, words: readonly string[]): string =>
        `looks like: ${text} [${words.join(", ")}]`,
      line: (text: string, times: number): string =>
        `  ${text}${times > 1 ? ` (${times} times)` : ""}`,
      more: (count: number, guesses: number): string =>
        `and ${count} more${guesses === 0 ? "" : guesses === count ? ", all guesses" : `, ${guesses} of them ${guesses === 1 ? "a guess" : "guesses"}`}`,
      moreIdeas: (count: number): string => `and ${count} more ${count === 1 ? "idea" : "ideas"}`,
      moreBranches: (count: number): string =>
        `and ${count} more ${count === 1 ? "branch" : "branches"}`,
      moreLine: (more: string): string => `  ${more}`,
      nothing: (against: "plan" | "goals"): string =>
        `  Nothing that looks like this ${against === "plan" ? "item" : "goal"}`,
      tooGeneral: (against: "plan" | "goals"): string =>
        against === "plan"
          ? "  No commit names this item, and its words are too general to guess"
          : "  The words of this goal are too general to guess",
      nothingFor: (ids: readonly string[]): string => `Nothing that looks like ${ids.join(", ")}`,
      off: (against: "plan" | "goals"): string =>
        against === "plan" ? "Not on your plan" : "Not on your goals",
      built: "Parked, and built anyway",
      builtNamed: (id: string, idea: string, commit: string, more: number): string =>
        `${id} ${idea}, named by: ${commit}${andMore(more)}`,
      builtGuess: (id: string, idea: string, commit: string, more: number): string =>
        `${id} ${idea}, looks like: ${commit}${andMore(more)}`,
      // Git cannot tell a squash merge from work that is still open, so the heading says so.
      branches:
        "On no main branch (a squash-merged branch still shows here, remote ones as of your last fetch)",
      detached: "no branch, on a detached HEAD",
      branch: (name: string, count: number): string => `${name}: ${changes(count)}`,
      // The line to pass on: counts only, no commit text and no name.
      share: "To share:",
      sharePlan: (mine: string, total: string, on: number, like: number, off: number): string =>
        `${mine}: ${total}, ${on} on my plan, ${like} that ${looks(like)} like it, ${off} not on it.`,
      shareGoals: (mine: string, total: string, like: number, goals: number, off: number): string =>
        `${mine}: ${total}, ${like} that ${looks(like)} like my ${goals === 1 ? "goal" : `${goals} goals`}, ${off} on something else.`,
      quiet: (week: string | undefined, running: boolean): string =>
        week === undefined
          ? "No commit in the last 7 days."
          : running
            ? "No commit this week."
            : `No commit in the week of ${week}.`,
      noneThere: "None of them is from that time.",
      onlyOwn: "Every commit only touches upstairs/ or AGENTS.md, so there is nothing to compare.",
      shallow: "This is a shallow clone, so some of its history is missing.",
      truncated: (count: number): string =>
        `This repository is large, so upstairs read only its newest ${count} commits.`,
      noFiles: "upstairs could not read the file names, so it used commit messages only.",
      noMain:
        "There is no main, master or trunk branch, so upstairs did not check what is on none.",
      withoutFile: (path: string): string => `The report leaves out ${path}.`,
      noGit: "upstairs could not find git. Install git, then run npx upstairs week again.",
      notRepo:
        "This folder is not in a git repository, and upstairs week reads git. Run it in your project's repository.",
      notTrusted:
        "Git does not trust this folder because another user owns it, so upstairs could not read its history.",
      unreadable: "upstairs could not read the history of this repository.",
    },
    unknownSubcommand: (name: string): string => `upstairs week has no command "${name}".`,
    noTerminal:
      "upstairs week new sets your plan, so it runs only in your terminal. Run it there yourself; an assistant never runs it.",
    noPlan:
      "There is no upstairs/plan.md to start a new week from, so upstairs changed nothing. Ask your coding agent to run the upstairs-interview skill, which writes your first plan.",
    already: (week: string): string =>
      `upstairs/plan.md is already the plan for the week of ${week}, so upstairs changed nothing.`,
    fromFriday: "From Friday on, npx upstairs week new starts the next week.",
    notUtf8:
      "upstairs/plan.md is not UTF-8 text, so upstairs could not keep it byte for byte and changed nothing. Save the file as UTF-8, then run npx upstairs week new again.",
    keptDiffers: (path: string): string =>
      `${path} is there already and differs from upstairs/plan.md, so upstairs changed nothing. Move or rename that file, then run npx upstairs week new again.`,
    notAFile: (path: string): string =>
      `${path} is not what upstairs expects there (a link, or a file in the place of a folder), so upstairs changed nothing. Move or rename it, then run npx upstairs week new again.`,
    // What will happen, before the first question.
    moves: (from: string, to: string): string =>
      `The week of ${to} starts with what is still open from the week of ${from}:`,
    nothingOpen: (from: string, to: string): string =>
      `Nothing is open from the week of ${from}, so the week of ${to} starts empty.`,
    item: (id: string, text: string): string => `  ${id} ${text}`,
    staysDone: (ids: readonly string[]): string =>
      `Done, and staying in the old week: ${ids.join(", ")}.`,
    notesMove: "The notes in upstairs/plan.md move along.",
    keeps: (path: string): string => `Your old plan stays in ${path}.`,
    openCards: (codes: readonly string[]): string =>
      `Still open for an item that stays there: ${codes.join(", ")}. Run npx upstairs desk to answer ${codes.length === 1 ? "it" : "them"}.`,
    // A folder with a Desk syncs before the plan is read, so the week starts from the Desk's plan.
    syncing: "upstairs syncs with your Desk first, which can update your files.",
    noSync:
      "The sync did not go through, so upstairs started no new week, and your plan stays as it is. Run npx upstairs week new again later.",
    signedOut:
      "This device is signed out, so changes from your Desk may be missing here. To get them, stop here, then run npx upstairs login and npx upstairs sync.",
    // The account's plan does not include sync, or no longer does.
    notOpen:
      "Sync is not open for your account now, so the new week stays on this computer, and changes from your Desk may be missing here.",
    neverSynced:
      "This folder has never synced on this computer, so the new week stays here. If your company has a Desk, stop here and run npx upstairs sync first.",
    // The Desk never goes back to an older week.
    syncs:
      "The new week goes to your Desk right after your yes, and desk undo no longer takes it back then.",
    untilYes: "upstairs writes nothing of the new week until your yes at the end. Ctrl+C stops.",
    ideas: "Your parked ideas, oldest first. Enter leaves an idea parked.",
    askIdea: (id: string): string => `Put ${id} into the week? [y/N] `,
    goal: (goal: string): string => `Quarter goal: ${goal}`,
    noGoal: "Your plan has no quarter goal.",
    askGoal: "New quarter goal (Enter keeps it): ",
    askGoalNone: "Quarter goal (Enter leaves it out): ",
    askPriorities: "New priorities, one per line. An empty line ends the list.",
    // The whole week, before the one yes.
    week: (to: string): string => `The week of ${to}`,
    empty: "  No items yet.",
    ask: (to: string): string => `Start the week of ${to}? [y/N] `,
    stopped: "upstairs started no new week, and your plan stays as it is.",
    changedMeanwhile:
      "Your plan or a parked idea changed while upstairs asked you, so upstairs started no new week. Run npx upstairs week new again to start from the change.",
    started: (to: string, count: number): string =>
      `Started the week of ${to} with ${count === 1 ? "1 item" : `${count} items`}.`,
    synced: "The new week is on your Desk, and desk undo no longer takes it back.",
    // desk undo.
    back: (from: string): string => `upstairs/plan.md is the week of ${from} again.`,
    keptGone: (path: string): string => `Took ${path} away.`,
    onDesk: (to: string): string =>
      `The week of ${to} may be on your Desk already, and the Desk never goes back to an older week, so upstairs took nothing back. Change upstairs/plan.md instead.`,
  },
  // upstairs skills check (plan P9, Task 2). The report's first line, its hints and the line
  // shape are the plan's; Brand scored the rest in Task 4 (BRD-15). Every name and path in a
  // line comes from the founder's folder, so the command prints it through oneLine.
  skills: {
    usage:
      "Usage: npx upstairs skills [check <folder> | import <folder> [--agent <slug>] [--accept]]",
    unknownSubcommand: (name: string): string => `upstairs skills has no command "${name}".`,
    needsFolder: "Name the skill folder to check, such as npx upstairs skills check ./my-skill.",
    needsImportFolder:
      "Name the skill folder to import, such as npx upstairs skills import ./my-skill.",
    needsAgent: "Name the agent after --agent, such as --agent juno.",
    agentTwice: "Name one agent with --agent.",
    checked: (name: string, verdict: string): string => `Checked ${name}: ${verdict}.`,
    verdicts: {
      pass: "no problems found",
      // `kinds`: the number of caution rules the check found, however many places each has. One
      // "Caution" line follows per rule, so the number is the number of those lines.
      caution: (kinds: number): string =>
        kinds === 1 ? "1 caution needs your OK" : `${kinds} cautions need your OK`,
      refuse: "refused, it does something Upstairs never allows",
      // The only danger is a name in SKILL.md that is not the folder's (a GitHub download adds
      // `-main` to the folder): a fix, not a skill Upstairs never allows.
      misnamed: "refused, the name in its SKILL.md is not its folder's name",
    },
    levels: { danger: "Danger", caution: "Caution" },
    finding: (level: string, place: string, sentence: string): string =>
      `  ${level} ${place} ${sentence}`,
    place: (file: string, line: number | null): string =>
      line === null ? file : `${file}:${line}`,
    // A finding about the whole folder names the folder.
    folderPlace: (name: string): string => `${name}/`,
    // A caution rule found in more than one place: one line with the number of places and the
    // first of them (`shown`), so the founder reads one line per kind, not one per link.
    places: (n: number, shown: string[]): string =>
      `${count(n)} places, ${n > shown.length ? "first " : ""}${shown.join(", ")}:`,
    // Principle 4: only the founder accepts a caution. The report's reader may be a coding agent,
    // so the hint goes through it to the founder, as the CLI's other founder-only lines do.
    acceptAsk: "Ask the founder whether to import it anyway.",
    // `args` is the folder, then `--agent <slug>` when the founder named an agent.
    acceptHint: (args: string): string =>
      `To import it, the founder runs npx upstairs skills import ${args} --accept.`,
    refuseHint: "Upstairs will not import this skill.",
    renameHint: (name: string): string =>
      `Rename the folder to the skill's name, ${name}, then run the command again.`,
    // upstairs skills import (plan P9, Task 3), scored in Task 4 (BRD-15).
    imported: (name: string, agent: string | undefined): string =>
      `Imported ${name} into .agents/skills/${name}.${agent === undefined ? "" : ` ${agent} now uses it.`}`,
    // The founder decision an import with accepted cautions records; `sentences` are the rule
    // sentences without their full stop, starting in lower case. The text puts each one back
    // as a sentence, so the decision reads as the report did.
    acceptedDecision: (name: string, sentences: string[]): string =>
      `Imported the skill ${name} and accepted its cautions. ${sentences
        .map((sentence) => `${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}.`)
        .join(" ")}`,
    // name_taken: `path` is the place that holds something else under the name (a folder of
    // another skill, a link, a file, or an import of another skill), or null when Upstairs ships
    // a skill of the name.
    nameTaken: (name: string, path: string | null): string =>
      path === null
        ? `Upstairs ships a skill named ${name}, so upstairs imported nothing. Rename the skill's folder and the name in its SKILL.md, then run the command again.`
        : `${path} is there already and upstairs did not import it, so upstairs imported nothing and left it alone. Rename the skill's folder and the name in its SKILL.md, then run the command again.`,
    badName: (name: string): string =>
      `${name} is a name a skill folder cannot have on Windows, so upstairs imported nothing. Rename the skill's folder and the name in its SKILL.md, then run the command again.`,
    reservedFile: (name: string, file: string): string =>
      `${name} holds ${file}, a file upstairs keeps for itself, so upstairs imported nothing. Delete that file from the skill's folder, then run the command again.`,
    blocked: (path: string, link: boolean): string =>
      `${path} is ${link ? "a link" : "not a folder"}, so upstairs imported nothing. Make it a folder, then run the command again.`,
    noAgent: (slug: string): string =>
      `upstairs has no agent ${slug} in upstairs/agents, so it imported nothing. Run npx upstairs team show to see the team.`,
    issues:
      "upstairs imported nothing because the files below have issues. Fix them, then run the command again.",
    // The generators refused after the import landed (a Claude Code project, --agent).
    notRegenerated:
      "The skill is imported, but the agent files are not up to date. Fix the issues above, then run npx upstairs team apply.",
    // One plain sentence per rule of the check (packages/core/src/skill-check/rules.ts).
    rules: {
      invalid_skill:
        "The skill's SKILL.md lacks a name or a description, or its name is not the folder's name.",
      hidden_text:
        "The skill hides characters you cannot see, which can change what an agent reads.",
      override_instructions:
        "The skill tells your agent to ignore its instructions, hide something from you or reveal its own instructions.",
      remote_code: "The skill downloads code and runs it.",
      exfiltration: "The skill sends data from your computer to another server.",
      secrets_access: "The skill reads keys, passwords or tokens on your computer.",
      destructive_command:
        "The skill runs a command that can delete your files, erase a disk or rewrite your project's shared history.",
      sends_for_founder: "The skill sends, posts or publishes something in your name.",
      obfuscated_code: "The skill hides code in encoded text that you cannot read.",
      binary_file:
        "The skill holds a program, an archive or a file that is not text, so you cannot read it.",
      too_large: `The skill is larger than upstairs checks: ${count(LIMITS.files)} files, ${size(LIMITS.totalBytes)} in all, ${size(LIMITS.textBytes)} of text, ${size(LIMITS.fileBytes)} for a text file and ${size(LIMITS.skillMdBytes)} for SKILL.md.`,
      runs_code: "The skill holds a script your agent can run.",
      network_access: "The skill links to a web address or connects to the internet.",
      broad_tools: "The skill asks to let your agent run any command or write any file.",
      html_comment: "The skill holds an HTML comment, text you do not see when the file is shown.",
      no_license: "The skill has no open license, so you may not be free to use it.",
    },
    // binary_file for a media file whose first bytes are not its format's (call 532).
    notItsKind:
      "The skill holds a file that is not the kind its name says, which can hide a program.",
    // binary_file at a line: the skill tells an agent to run a media file (call 532).
    runsMedia:
      "The skill runs a file named as an image, a font or another media file, which can hide a program.",
    // unreadable_files, the one caution for every media file of a skill (call 532), with their
    // number. An agent may still open an image, so the founder gives his OK.
    unreadableFiles: (n: number): string =>
      n === 1
        ? "The skill holds 1 image, font or other file the check cannot read."
        : `The skill holds ${count(n)} images, fonts or other files the check cannot read.`,
    // A folder past one of the limits in LIMITS (call 532). `path` and `bytes` name the file for
    // the limit of one text file. It asks the founder for nothing: the skill is someone else's.
    tooLarge: (
      folder: string,
      limit: SizeLimit,
      path: string | null,
      bytes: number | null,
    ): string => {
      switch (limit) {
        case "files":
          return `${folder} holds more than ${count(LIMITS.files)} files, the most upstairs reads. ${CHECKED_NOTHING}`;
        case "folders":
          return `${folder} holds more than ${count(LIMITS.files)} folders, the most upstairs reads. ${CHECKED_NOTHING}`;
        case "totalBytes":
          return `${folder} holds more than ${size(LIMITS.totalBytes)}, the most upstairs reads. ${CHECKED_NOTHING}`;
        case "textBytes":
          return `${folder} holds more than ${size(LIMITS.textBytes)} of text, the most upstairs reads. ${CHECKED_NOTHING}`;
        case "fileBytes":
          return `${path === null ? folder : `${folder}/${path}`} is ${sizeOver(bytes ?? 0, LIMITS.fileBytes)}, and upstairs reads at most ${size(LIMITS.fileBytes)} of a text file. ${CHECKED_NOTHING}`;
      }
    },
    // A folder the reader refuses before the check (packages/cli/src/skill-folder.ts). `folder`
    // is the folder as the founder named it; `path` the place in it, or null for the folder.
    problems: {
      not_a_folder: (folder: string, _path: string | null): string =>
        `upstairs found no folder at ${folder}. Name the folder that holds the skill's SKILL.md.`,
      no_skill_md: (folder: string, _path: string | null): string =>
        `${folder} has no SKILL.md, so it is not a skill. Name the folder that holds the skill's SKILL.md.`,
      symlink: (folder: string, path: string | null): string =>
        `${path === null ? folder : `${folder}/${path}`} is a link, and upstairs does not follow links in a skill, so it checked nothing. Replace the link with the real file or folder, then run the command again.`,
      unreadable: (folder: string, path: string | null): string =>
        `upstairs cannot read ${path === null ? folder : `${folder}/${path}`}, so it checked nothing. Check that it is a file or a folder you can read, then run the command again.`,
    },
  },
  // upstairs logout (call 349).
  logout: {
    // The host, not the company name the credentials kept at login, which the first sync's
    // import can change (ruling R4).
    done: (host: string): string => `Signed out of ${host} on this device.`,
    notSignedIn: (host: string): string => `This device is not signed in to ${host}.`,
    which: (host: string, count: number): string =>
      `This device is signed in to ${count} companies on ${host}. Run npx upstairs logout in the folder of the one to sign out, or npx upstairs logout --all.`,
    localOnly: "upstairs deleted the token on this device.",
    serverCopyStays: (host: string, devicesUrl: string): string =>
      `upstairs could not reach ${host}, so the token still works there until you sign out this device on ${devicesUrl}.`,
  },
  // upstairs sync (Task A5, calls 350 to 358). Lines from the plan are marked; the others wait
  // for Brand's review in Task A6. No line prints the token or a line of the founder's files.
  sync: {
    usage: "Usage: npx upstairs sync",
    // The plan's line (call 356).
    imported: (company: string): string =>
      `Imported your upstairs/ files into ${company}. From now on, npx upstairs sync keeps them in step with your Desk.`,
    importedNoName:
      "Imported your upstairs/ files. From now on, npx upstairs sync keeps them in step with your Desk.",
    // The plan's line.
    synced: (sent: number, received: number): string =>
      `Synced: ${sent} ${sent === 1 ? "change" : "changes"} sent, ${received} received.`,
    inStep: "Your files and your Desk were in step already.",
    // The plan's line.
    conflicted: (count: number): string =>
      `${count} ${count === 1 ? "change" : "changes"} conflicted. Read upstairs/sync-conflicts.md to see which version upstairs kept for each one.`,
    signedOut: (host: string): string =>
      `This device is not signed in to ${host}. Run npx upstairs login, then npx upstairs sync.`,
    unauthorized: (host: string): string =>
      `This device is no longer signed in to ${host}. Run npx upstairs login, then npx upstairs sync.`,
    // The plan's line (call 347).
    notOpen: "Sync is not open for your account yet.",
    offline: (host: string): string =>
      `upstairs could not reach ${host}, so your files are unchanged. Run npx upstairs sync again when you are online.`,
    stale:
      "Your Desk changed during each of 3 tries, so your files are unchanged. Run npx upstairs sync again.",
    lost: "An assistant or another sync held upstairs/ during each of 3 tries, so this sync changed none of your files. Run npx upstairs sync again.",
    // A round the server took that no round could write to the files (A5 fix round 3).
    // The result and its notes stay in .upstairs/pending.json, and the next sync writes them (A6).
    lostNotes: (count: number): string =>
      `Your Desk took your changes, but an assistant or another sync held upstairs/, so this sync could not update your files${count === 0 ? "" : ` or write ${count} conflict ${count === 1 ? "note" : "notes"}`} yet. upstairs kept ${count === 0 ? "the update" : "both"} in .upstairs/ for the next sync. Run npx upstairs sync again.`,
    // An earlier sync's round this sync finished and wrote, then the rest failed (final review,
    // item 5). Brand settles these in its next pass.
    finishedFirst: (sent: number, received: number): string =>
      `upstairs finished your last sync first and wrote it to your files: ${sent} ${sent === 1 ? "change" : "changes"} sent, ${received} received.`,
    finishedImport:
      "upstairs finished importing your upstairs/ files first, and recorded what your files and your Desk hold now.",
    restStopped: "The rest of this sync did not go through:",
    partial: (line: string): string =>
      `upstairs finished your last sync first and wrote it to your files, then the rest stopped: ${line}`,
    // .upstairs/pending.json, an earlier sync's unfinished round, did not read or names another
    // server or company (A6). The sync goes on.
    pendingDropped:
      "upstairs deleted an unfinished earlier sync from .upstairs/ because it could not read it or it was for another company or server. This sync compares your files with your Desk as usual.",
    tryAgain:
      "Your Desk is busy right now, so your files are unchanged. Run npx upstairs sync again.",
    tooMany:
      "This device synced too often in the last minute. Wait a minute, then run npx upstairs sync again.",
    tooLarge:
      "Your changes are larger than 2 MB, so your Desk did not take them. Your files are unchanged.",
    // Phase H, H12: the Desk's trigger refused a cap; the place is "upstairs/agents/<slug>.md
    // budget.monthly_eur". Not yet reviewed by Brand.
    overCloudAgents: (place: string): string =>
      `${place}: at most 8 agents can run in the cloud. Set this one to 0 to run it in your own tool.`,
    overCredit: (place: string): string =>
      `${place}: your cloud agents' caps add up to more than your credit. Lower this cap, or set another agent's to 0.`,
    refused: (code: string, place: string | undefined): string =>
      place === undefined
        ? `Your Desk refused the changes (${code}), so your files are unchanged. Run npx upstairs doctor, fix what it names, then run npx upstairs sync again.`
        : `Your Desk refused the changes at ${place} (${code}), so your files are unchanged. Fix that place, then run npx upstairs sync again.`,
    status: (host: string, status: number): string =>
      `${host} answered with status ${status}, so your files are unchanged. Run npx upstairs sync again later.`,
    badAnswer: (host: string): string =>
      `${host} sent an answer upstairs cannot read, so your files are unchanged. Update upstairs, then run npx upstairs sync again.`,
    // .upstairs, where upstairs keeps its sync state, is a link, a file or anything else that is
    // not a folder (a cloned repo can commit one).
    stateLinked:
      ".upstairs is not a folder, so upstairs did not sync and your files are unchanged. Delete .upstairs, then run npx upstairs sync again. If it is a link, the file or folder it points to stays.",
    busy: "An assistant is writing to upstairs/ right now. Run npx upstairs sync again in a moment.",
    issues:
      "upstairs/ has issues, so upstairs did not sync. Fix the files below, then run npx upstairs sync again.",
    // The server took the round's changes, then a file broke before the result was written.
    issuesAfter: (count: number): string =>
      `Your Desk took your changes, but upstairs/ has issues, so this sync could not update your files${count === 0 ? "" : ` or write ${count} conflict ${count === 1 ? "note" : "notes"}`} yet. upstairs kept ${count === 0 ? "the update" : "both"} in .upstairs/ for the next sync. Fix the files below, then run npx upstairs sync again.`,
    overBounds:
      "Some fields are too long or hold characters your Desk cannot store, so upstairs did not sync. Fix the fields below, then run npx upstairs sync again.",
    noCompany:
      "No company yet, so there is nothing to sync. Ask your coding agent to run the upstairs-interview skill.",
    // Two companies on one computer. Not yet reviewed by Brand.
    otherCompany: (desk: string | undefined): string =>
      `This folder belongs to another company than the one this device is signed in to${desk === undefined ? "" : ` (${desk})`}, so upstairs did not sync and changed nothing. To sync this folder, run npx upstairs login in it with its own company's account; your other sign-in stays.`,
    otherName: (file: string, desk: string): string =>
      `upstairs/company.md is about ${file}, but this device is signed in to ${desk}, so upstairs did not sync and changed nothing. If they are two companies, run npx upstairs login --another with ${file}'s account. If they are one, write the name ${desk} in upstairs/company.md, then run npx upstairs sync.`,
    otherServer: (from: string, host: string): string =>
      `This folder syncs with ${from}, not with ${host}, so upstairs did not sync and changed nothing. To connect it to ${host} instead, delete its .upstairs folder, then run npx upstairs sync.`,
    ownerUnknown:
      "upstairs cannot read in .upstairs/sync.json which company this folder syncs with, so it did not sync and changed nothing. Delete the folder .upstairs, then run npx upstairs sync: it goes by the name in upstairs/company.md.",
    noFileName:
      "This folder was never synced, and it has no upstairs/company.md that names its company, so upstairs did not sync and changed nothing. Bring company.md back, then run npx upstairs sync.",
    noDeskName:
      "This folder was never synced, and your Desk has no company name yet to compare it with, so upstairs did not sync and changed nothing. Sync the folder you set the company up in first.",
    whichCompany: (count: number): string =>
      `This folder was never synced, and upstairs cannot tell which of your ${count} companies it belongs to, so it did not sync and changed nothing. Run npx upstairs logout --all, then npx upstairs login with this folder's company, then npx upstairs sync. After that, npx upstairs login --another brings the others back.`,
    neverSynced:
      "This folder was never synced. Run npx upstairs sync in it once to connect it to your Desk.",
    agentsNotUpdated:
      "AGENTS.md does not have this change yet. Run npx upstairs team apply to see why.",
    generatedFailed:
      "Synced, but the generated files are not up to date. Run npx upstairs team apply to see why.",
    // One line on stderr in upstairs mcp's server log; a tool call never fails for it (call 358).
    mcpFailed: (reason: string): string => `upstairs mcp could not sync: ${reason}`,
    // After a write of upstairs desk or upstairs parked (call 358): the change stands.
    afterWriteFailed: (reason: string): string =>
      `Your change is saved in upstairs/, but upstairs could not sync it with your Desk: ${reason}`,
    // After `desk undo` of a choice on the Desk, when the sync that follows fails: nothing was
    // written to the files; the reason carries the cause and the next step (decision 430).
    afterUndoFailed: (reason: string): string =>
      `The sync after your undo reported a problem: ${reason}`,
    mcpIssues: "upstairs/ has issues. Run npx upstairs doctor.",
  },
  // The credentials file (call 349). A line names the path, never what the file holds.
  credentials: {
    insecure: (path: string): string =>
      `${path} can be read or changed by other users, so upstairs did not use it. Run chmod 600 on it and chmod 700 on its folder, then run the command again.`,
    notAFile: (path: string): string =>
      `${path} is not a regular file, so upstairs did not use it. Delete it, then run npx upstairs login.`,
    unreadable: (path: string): string =>
      `upstairs cannot read ${path} as its credentials file. Delete it, then run npx upstairs login.`,
  },
  // upstairs init --from <code|file.zip>. The code is the founder's secret, so
  // no line prints it; the host the CLI fetched from is printed instead.
  initFrom: {
    needsValue: "Add a code or a .zip file after --from, such as npx upstairs init --from abc123.",
    // `npx upstairs init <code>` without --from; the line never holds the value.
    missingFrom: "Add --from before the code: npx upstairs init --from <code>",
    notACode: (value: string): string =>
      `"${value}" is not a code or a .zip file. A code has 6 to 64 letters, digits or dashes.`,
    badUrl:
      "UPSTAIRS_URL must be an https address without a user, a query or a fragment, such as https://buildupstairs.com. Fix it or unset it, then run the command again.",
    fetching: (host: string): string => `upstairs is fetching your interview result from ${host}.`,
    expired:
      "The code did not work. A code works once and lasts 7 days. Make a new one on your interview page, then run the command again.",
    // After the refusal line, when init --from downloaded a code's bundle and then wrote
    // nothing or stopped: the download used the code up (P6).
    codeUsedUp:
      "This run used up the code. Make a new one on your interview page before you run the command again.",
    status: (host: string, status: number): string =>
      `${host} answered with status ${status}. Try again later.`,
    redirect: (host: string): string =>
      `${host} answered with a redirect. Upstairs only reads codes from ${host} itself.`,
    unreachable: (host: string): string =>
      `upstairs could not reach ${host}, so it wrote nothing. Check your connection, then run the command again.`,
    timeout: (host: string): string =>
      `${host} did not answer within 10 seconds, so upstairs wrote nothing. Run the command again in a minute.`,
    answerTooLarge: (host: string): string =>
      `The answer from ${host} is larger than 5 MB, so upstairs stopped reading it and wrote nothing.`,
    noFile: (path: string): string =>
      `upstairs found no zip file at ${path}. Check the path, then run the command again.`,
    fileTooLarge: (path: string): string =>
      `${path} is larger than 5 MB, so upstairs wrote nothing. Check that you picked the zip file from your interview.`,
    bundleIssues:
      "upstairs wrote nothing because the interview result has the issues below. Get a new code or zip file from your interview, then run the command again.",
    exists: (path: string): string =>
      `${path} is there already and differs from the interview result, so upstairs wrote nothing. Move it out of upstairs/, then run the command again.`,
    notAFolder: (path: string): string =>
      `${path} is a file or a symlink, so upstairs wrote nothing. Make it a folder, then run the command again.`,
    folderIssues:
      "upstairs wrote nothing because files in upstairs/ have the issues below. Fix them, then run the command again.",
    writeFailed: (message: string): string =>
      `upstairs stopped after it wrote the files above: ${message}. Run the command again; it keeps the files that are there.`,
    generateFailed:
      "The company files are in upstairs/, but upstairs wrote no generated file. Fix the issues above, then run npx upstairs team apply.",
    notShipped: (name: string): string =>
      `The ${name} skill is not shipped yet, so the agents that list it work without it.`,
    // Spec 6.2: an agent from a bundle is a proposal until the founder accepts it.
    proposed: (slug: string, name: string, role: string): string =>
      `Proposed ${slug}: ${name} (${role}).`,
    ready: (root: string): string => `upstairs set up ${root} from your interview result.`,
    next: "Next: run npx upstairs status.",
    offerWeek:
      "To see this week's commits against your plan, run npx upstairs week. It reads git on this computer and sends nothing.",
    nextProposals:
      "Next: run npx upstairs team show, then npx upstairs team accept with the agents you want.",
  },
  // Issues readBundle finds in a zip. A message with an entry name reads after
  // `<name>: `; the others stand alone.
  bundle: {
    notAZip: "The interview result is not a zip file upstairs can read.",
    tooManyEntries: "The interview result has more than 200 entries.",
    tooLarge: "The interview result holds more than 5 MB of text.",
    outside: "is outside upstairs/",
    dotSegment: "has a . or .. part or an empty part",
    absolute: "is an absolute path",
    backslash: "uses a backslash; zip entries use /",
    badCharacter: "holds a character a file name may not hold (: or NUL)",
    notMarkdown: "is not a .md file",
    unknownFile: "is not a file upstairs uses",
    decisions:
      "A bundle cannot carry decisions. Only the founder records them with npx upstairs team accept.",
    unknownFolder: "is not a folder upstairs uses",
    overlap: "The interview result has zip entries that share or overlap their data.",
    twice:
      "is in the interview result twice (names that differ only in case, and an agent in both agents/ and proposal/, count as the same)",
    entryTooLarge: "is larger than 1 MB",
    sizeMismatch: "has a size that differs from the size its zip entry declares",
    badMethod: "uses a compression method upstairs does not read",
    encrypted: "is encrypted",
    badEntry: "could not be unpacked",
    badCrc: "does not match its checksum",
    notUtf8: "is not UTF-8 text",
    missing: "is missing from the interview result",
    // Stands alone: init --from prints it before it fetches, readBundle throws it.
    noCrc32:
      "This Node cannot check zip files because it has no zlib.crc32, so upstairs wrote nothing. Install Node 22.2 or newer, then run the command again.",
  },
  team: {
    usage:
      "Usage: npx upstairs team [show | propose | accept <slug...> | accept --all | remove <slug> | apply]",
    unknownSubcommand: (name: string): string => `upstairs team has no command "${name}".`,
    notSlug: (arg: string): string =>
      `"${arg}" is not an agent slug. The slug is the file name without .md, such as growth-seo.`,
    acceptNeedsSlugs:
      "Name the agents to accept, such as npx upstairs team accept builder support, or use --all.",
    allOrSlugs: "Use --all or name the agents, not both.",
    removeNeedsSlug: "Name one agent to remove, such as npx upstairs team remove support.",
    noFolder: "This project has no upstairs folder. Run npx upstairs init first.",
    notAFolder: (path: string): string =>
      `${path} is a file or a symlink, so upstairs wrote nothing. Make it a folder, then run the command again.`,
    notAFile: "is a symlink or a folder, so upstairs does not read or write it",
    proposeIssues:
      "upstairs/company.md or upstairs/plan.md has issues, so upstairs proposed no agent. Fix the files below, then run npx upstairs team propose again.",
    proposed: (name: string, role: string, goal: string, path: string): string =>
      `Proposed ${name}, ${role}: ${goal} (${path})`,
    kept: (path: string): string => `Kept ${path} as it is.`,
    onTeam: (name: string, path: string): string => `${name} is on the team already (${path}).`,
    proposeNext:
      "Nothing joins the team until the founder accepts it with npx upstairs team accept <slug> or npx upstairs team accept --all.",
    acceptIssues:
      "upstairs accepted no agent because the files below have issues. Fix them, then run the command again.",
    noProposal: (slug: string): string =>
      `upstairs has no proposal named ${slug}, so it accepted no agent. Run npx upstairs team show to see the proposals.`,
    proposedAgain: (slug: string): string =>
      `upstairs/agents/${slug}.md is on the team already and upstairs/proposal/${slug}.md proposes it again, so upstairs accepted no agent. Run npx upstairs team remove ${slug} to delete the proposal, or edit the agent file to change the agent.`,
    noProposals:
      "There are no proposals to accept. Run npx upstairs team propose to propose a team.",
    moved: (from: string, to: string): string => `Moved ${from} to ${to}.`,
    recorded: (id: string): string =>
      `Recorded the founder decision ${id} in upstairs/decisions.md.`,
    member: (name: string, role: string): string => `${name} (${role})`,
    acceptedDecision: (members: string[]): string => `Accepted ${members.join(", ")}.`,
    removedDecision: (member: string): string => `Removed ${member} from the team.`,
    removeIssues:
      "upstairs removed nothing because the files below have issues. Fix them, then run the command again.",
    nothingToRemove: (slug: string): string =>
      `upstairs has no proposal or agent named ${slug}, so it removed nothing. Run npx upstairs team show to see the team.`,
    stillOnTeam: (slug: string): string =>
      `upstairs/agents/${slug}.md stays on the team. If the founder wants it off the team, run npx upstairs team remove ${slug}.`,
    planItemLeft: (id: string, slug: string): string =>
      `${id} in upstairs/plan.md still names ${slug}. Ask your coding agent to give it another agent or none.`,
    proposedHeading: "Proposed",
    teamHeading: "Team",
    line: (slug: string, name: string, role: string, goal: string): string =>
      `  ${slug}  ${name}  ${role}  ${goal}`,
    noneProposed: "  No proposals. Run npx upstairs team propose to propose a team.",
    noneOnTeam: "  No agents are on the team yet.",
    wrote: (path: string): string => `Wrote ${path}.`,
    deleted: (path: string): string => `Deleted ${path}.`,
    notShipped: (skill: string): string => `${skill} is not shipped yet`,
    upToDate: "The generated files are up to date.",
    notApplied:
      "The change is in upstairs/, but upstairs wrote no generated file. Fix the issues above, then run npx upstairs team apply.",
  },
  floors: FLOOR_NAMES,
  noCompany: "No company yet. Ask your coding agent to run the upstairs-interview skill.",
  status: {
    usage: "Usage: npx upstairs status",
    notAFolder: (path: string): string =>
      `${path} is a file or a symlink, so upstairs cannot read the company. Make it a folder, then run npx upstairs status again.`,
    issues:
      "Some files in upstairs/ have issues, so upstairs shows only what it could read. Run npx upstairs doctor to see how to fix them.",
    company: (name: string, stage: number, floor: string): string =>
      `${name}, floor ${stage} · ${floor}`,
    week: (weekStart: string): string => `Week of ${weekStart}`,
    oldWeek: (weekStart: string): string =>
      `This plan is for the week of ${weekStart}. Run npx upstairs week new to start a new week.`,
    item: (done: boolean, id: string, text: string): string =>
      `${done ? "[x]" : "[ ]"} ${id} ${text}`,
    noItems: "The plan has no items yet.",
    // Each tool's part of the plan, in PLAN_TOOLS' order; only when an item names a tool.
    parts: (parts: readonly (readonly [PlanTool, readonly string[]])[]): string =>
      `Parts: ${parts.map(([tool, ids]) => `${TOOL_NAMES[tool]} ${ids.join(", ")}`).join(" · ")}`,
    teamHeading: "Team",
    member: (name: string, role: string, goal: string): string => `  ${name} (${role}): ${goal}`,
    noTeam:
      "No agents are on the team yet. Ask your coding agent to run the upstairs-team-builder skill.",
    desk: (open: number, code: string, title: string): string =>
      `Desk: ${open} open ${open === 1 ? "card" : "cards"}. Newest: ${code} · ${title}`,
    noDesk: "Desk: no open cards",
    parked: (open: number): string =>
      `Parked: ${open} open ${open === 1 ? "idea" : "ideas"} for your Friday review`,
    noParked: "Parked: no open ideas",
    // What a tool reported and the founder has not answered (rows 6 and 7, decision 795). Not
    // yet reviewed by Brand.
    waitsHeading: "Waiting for your yes",
    waitsDecision: (id: string, date: string, source: string, text: string): string =>
      `  ${id} · ${date} · ${source} · ${text}`,
    waitsMore: (count: number): string =>
      `  ${count} more ${count === 1 ? "is" : "are"} in upstairs/decisions.md.`,
    waitsCut:
      "  A text that ends in … is cut here. The command shows all of it before it asks you.",
    waitsHow: (id: string): string =>
      `  Confirm one with npx upstairs decide ${id} --confirm, or take it off with npx upstairs decide ${id} --discard.`,
    waitsItem: (id: string, text: string): string => `  ${id} is reported as done: ${text}`,
    waitsItemHow: (id: string): string => `  If it is, run npx upstairs done ${id}.`,
    // After a sync (Task A5, call 354): the time of the last one and its conflict notes.
    lastSync: (date: string, time: string): string => `Last sync with your Desk: ${date} ${time}`,
    syncNotes: (count: number): string =>
      `That sync wrote ${count} ${count === 1 ? "note" : "notes"} to upstairs/sync-conflicts.md.`,
    // Under the plan: which tools read it from AGENTS.md (week-2 plan, Task 3). Setup text, so
    // it names products (principle 10), and only tools tested with upstairs (decision 130).
    reach: {
      readers: (names: readonly string[]): string =>
        `${listOf(names)} ${names.length === 1 ? "reads" : "read"} this plan from AGENTS.md.`,
      noTool:
        "No tool reads this plan yet: upstairs finds no Claude Code or Codex setup in this project.",
      noReader: "No tool reads this plan yet.",
      noSection:
        "AGENTS.md has no upstairs section, so no tool reads this plan. Run npx upstairs team apply.",
      unreadable:
        "upstairs cannot read its section of AGENTS.md, so it cannot tell which tool reads this plan. Run npx upstairs doctor to see why.",
      stale:
        "AGENTS.md is out of date, so your tools read an older version. Run npx upstairs team apply.",
      noImport: (path: string): string =>
        `${path} does not import AGENTS.md, so Claude Code does not read this plan. Run npx upstairs team apply.`,
      localOnly:
        "CLAUDE.local.md stops Claude Code from reading AGENTS.md, so it does not read this plan. Add the line @AGENTS.md to the top of CLAUDE.local.md.",
      unknown: (path: string): string =>
        `upstairs cannot read ${path}, so it cannot tell whether Claude Code reads this plan.`,
      override:
        "AGENTS.override.md sits next to AGENTS.md, so Codex reads that file and not this plan.",
    },
  },
  // doctor prints one line per check. The founder's coding agent follows each
  // problem line word for word, so every one names the fix.
  doctor: {
    usage: "Usage: npx upstairs doctor",
    ok: (what: string): string => `ok  ${what}`,
    node: (version: string): string => `Node ${version}`,
    version: (version: string): string => `upstairs ${version}`,
    format: (format: number): string => `Folder format ${format}`,
    // The range of `engines` in package.json (decision 161).
    oldNode: (version: string): string =>
      `upstairs needs Node 20.15 to 20.x, or 22.2 and later, and this is Node ${version}. Install Node 22.2 or newer, then run npx upstairs doctor again.`,
    root: (root: string): string => `Project root ${root}`,
    noRoot: (cwd: string): string =>
      `upstairs found no project root in ${cwd} or a folder above it. Run npx upstairs init in your project's root folder.`,
    noFolder: (root: string): string =>
      `${root} has no upstairs folder. Run npx upstairs init first.`,
    notAFolder: (path: string): string =>
      `${path} is a file or a symlink, so upstairs cannot read the company. Make it a folder, then run npx upstairs doctor again.`,
    files: "The files in upstairs/",
    // C3 1.1: an empty topic is allowed, so a missing one is named in an ok line, not a problem.
    topics: (missing: readonly string[]): string =>
      missing.length === 0
        ? "Company topics"
        : `Company topics. Not started yet: ${missing.join(", ")}. The first line you capture to a topic starts it.`,
    unscopedQuality: (path: string, line: string): string =>
      `${path}: "${line}" reaches no run, because it starts with no kind of work. Start the line with the kind of work, or "All", then a colon, like "Article: under 1,200 words".`,
    unscopedLesson: (path: string, line: string, example: string): string =>
      `${path}: "${line}" reaches no agent, because it starts with no name from your team. Start the line with the agent's name, or "All", then a colon, like "${example}: keep it short".`,
    // A founder line (decision 761): no fix to copy, so an agent does not rewrite it.
    founderQuality: (path: string, line: string): string =>
      `${path}: "${line}" reaches no run, because it starts with no kind of work. The founder wrote this line, so the founder decides how it changes. An agent leaves it as it is and tells the founder.`,
    founderLesson: (path: string, line: string): string =>
      `${path}: "${line}" reaches no agent, because it starts with no name from your team. The founder wrote this line, so the founder decides how it changes. An agent leaves it as it is and tells the founder.`,
    issue: (path: string, message: string): string =>
      `${path}: ${message}. Edit ${path} to fix it.`,
    noPlan:
      "upstairs/plan.md is missing. Ask your coding agent to run the upstairs-interview skill.",
    noAgentFile: (path: string, message: string): string => `${path}: ${message}.`,
    // A field the database would refuse (calls 231 and 356): sync could not
    // store it, so the founder fixes it in the file before the first sync.
    tooLong: (path: string, field: string, count: number, max: number): string =>
      `${path}: ${field} has ${count.toLocaleString("en-US")} characters, and sync stores at most ${max.toLocaleString("en-US")}. Shorten ${field} in ${path}.`,
    lineBreak: (path: string, field: string): string =>
      `${path}: ${field} has a line break, and sync stores it on one line. Put ${field} on one line in ${path}.`,
    emptyField: (path: string, field: string): string =>
      `${path}: ${field} is empty, and sync needs at least 1 character. Fill in ${field} in ${path}, or remove it.`,
    numberTooLarge: (path: string, field: string, max: number): string =>
      `${path}: ${field} has a number above ${max.toLocaleString("en-US")}, the most sync stores. Give it a smaller number in ${path}.`,
    nulCharacter: (path: string, field: string): string =>
      `${path}: ${field} holds the character U+0000, which sync cannot store. Delete that character from ${field} in ${path}.`,
    // Accepting an agent is the founder's decision, so the coding agent asks first.
    noAgentAccept: (id: string, slug: string): string =>
      `Ask the founder whether to give ${id} another agent in upstairs/plan.md, or to accept ${slug} with npx upstairs team accept ${slug}.`,
    noAgentBuilder: (id: string, slug: string): string =>
      `Ask the founder whether to give ${id} another agent in upstairs/plan.md, or to add ${slug} to the team with the upstairs-team-builder skill.`,
    notChecked:
      "upstairs checks the generated files and the skills once the files in upstairs/ have no issues.",
    missing: (path: string): string => `${path} is missing. Run npx upstairs team apply.`,
    stale: (path: string): string => `${path} is out of date. Run npx upstairs team apply.`,
    noSection: "AGENTS.md has no upstairs section. Run npx upstairs team apply.",
    agentsLink:
      "AGENTS.md is a link, so upstairs cannot write its section there. Show this line to the founder.",
    agentsFolder:
      "AGENTS.md is a folder, so upstairs cannot write its section there. Show this line to the founder.",
    orphan: (path: string): string =>
      `${path} belongs to no agent on the team. Run npx upstairs team apply to delete it.`,
    // Claude Code reads CLAUDE.md instead of AGENTS.md; the import line fixes it.
    imports: (path: string): string => `${path} imports AGENTS.md`,
    noImport: (path: string): string =>
      `${path} does not import AGENTS.md, so Claude Code does not see the upstairs rules. Run npx upstairs team apply.`,
    // upstairs never writes CLAUDE.local.md, so the coding agent asks the
    // founder; the line starts with "Ask the founder" for the skills' first rule.
    localOnly:
      "Ask the founder to add the line @AGENTS.md to the top of CLAUDE.local.md: it stops Claude Code from reading AGENTS.md.",
    // `dir` is .agents/skills, or .claude/skills when Claude Code is detected.
    skill: (name: string, dir: string): string => `${dir}/${name}`,
    notInstalled: (name: string, dir: string): string =>
      `The ${name} skill is not installed in ${dir}. Run npx upstairs team apply.`,
    // Starts with "Ask the founder", so the skills' first doctor rule fits and
    // the coding agent asks before it runs team apply.
    notOwnedNoSkill: (name: string, dir: string): string =>
      `Ask the founder to remove \`${dir}/${name}\`. It has no SKILL.md and upstairs did not write it. Then run npx upstairs team apply.`,
    // One line per blocked path, not per skill: `.claude`, `.claude/skills`,
    // `.agents`, `.agents/skills` or a skill folder. Only the founder can fix it.
    skillsLink: (path: string): string =>
      `\`${path}\` is a link, so upstairs cannot install skills there. Show this line to the founder.`,
    skillsNotAFolder: (path: string): string =>
      `\`${path}\` is not a folder, so upstairs cannot install skills there. Show this line to the founder.`,
    notShipped: (name: string): string =>
      `The ${name} skill is not shipped yet, so the agents that list it work without it.`,
    // A skill `upstairs skills import` wrote, with its record (plan P9).
    importedSkill: (name: string): string =>
      `.agents/skills/${name}, imported and unchanged since its check`,
    importChanged: (name: string): string =>
      `The skill ${name} changed since its check. To check it again, import its original folder with npx upstairs skills import <folder>. npx upstairs skills check .agents/skills/${name} shows what the check finds in it now.`,
    importUnreadable: (name: string): string =>
      `upstairs cannot read the record of the check for the skill ${name} in .agents/skills/${name}. Ask the founder to delete .agents/skills/${name}, then to import the skill again with npx upstairs skills import.`,
    // A note, not a problem: the file syncs fine, the cloud just never runs the line (D1).
    badSchedule: (slug: string, path: string, schedule: string): string =>
      `${slug} will not run in the cloud: ${path} has the schedule "${schedule}", which upstairs cannot read. Write it like "weekdays 09:00" or "mon,wed 09:00, 14:00" in ${path}.`,
    // 0.1.2: keys this version does not know, in the plan (`id`: at that item) or in an agent file,
    // stay in the file; a note, not a problem. A misspelt optional field reads the same way.
    unknownFields: (path: string, id: string | undefined, keys: readonly string[]): string => {
      const one = keys.length === 1;
      return `${path}${id === undefined ? "" : `: ${id}`} has ${one ? "a field" : "fields"} this version of upstairs does not know (${keys.join(", ")}). upstairs keeps ${one ? "it" : "them"} in your file and does not use ${one ? "it" : "them"}. Check the spelling. If a newer upstairs wrote ${one ? "it" : "them"}, update with npx upstairs@latest.`;
    },
    // A note, not a problem: the next write of a server replaces the lock.
    staleLock: (path: string): string =>
      `${path} is left from an Upstairs server that stopped. The next write replaces it, and you can delete it.`,
    passed: "upstairs found no problems.",
    failed: (count: number): string =>
      count === 1
        ? "upstairs found 1 problem. Fix it as its line says, then run npx upstairs doctor again."
        : `upstairs found ${count} problems. Fix them as the lines say, then run npx upstairs doctor again.`,
    // Some problems are founder lines (decisions 761, 764): the closing line names no fix for them.
    failedFounder: (count: number, founder: number): string => {
      const found = count === 1 ? "upstairs found 1 problem." : `upstairs found ${count} problems.`;
      const waits =
        founder === 1
          ? "1 line is the founder's and waits for the founder."
          : `${founder} lines are the founder's and wait for the founder.`;
      const others = count - founder;
      if (others === 0) return `${found} ${waits}`;
      const fix =
        others === 1
          ? "Fix the other problem as its line says"
          : `Fix the other ${others} as their lines say`;
      return `${found} ${waits} ${fix}, then run npx upstairs doctor again.`;
    },
  },
  // The one line per detected tool that `init` and `team apply` print (P2c, decision 759). Setup
  // text may name products (principle 10); upstairs writes no tool's configuration (spec 6.3).
  // The tools upstairs names by name: tested with it (decision 130), setup text (principle 10).
  toolNames: { claudeCode: "Claude Code", codex: "Codex" },
  setup: {
    claudeCode: `Connect Claude Code once: ${CLAUDE_CODE_SETUP}`,
    codex: `Connect Codex once: ${CODEX_SETUP}`,
  },
  // upstairs mcp. While it serves, stdout carries only the protocol, so every
  // line but the help goes to stderr. The help is setup text and may name
  // products (principle 10).
  mcp: {
    usage: MCP_USAGE,
    help: [
      MCP_USAGE,
      "",
      "Serves this project's upstairs/ folder to your AI tools over MCP, on stdin and stdout. Your tool starts it and stops it.",
      "",
      "Set it up once:",
      `  Claude Code:  ${CLAUDE_CODE_SETUP}`,
      `  Codex:        ${CODEX_SETUP}`,
      "  Other tools:  add a stdio server with the command npx -y upstairs mcp --root <your project folder>",
      "",
      "--root <folder>  The project folder that holds upstairs/. Without it, upstairs looks from the folder your tool starts it in.",
    ],
    needsRoot: "--root needs a folder.",
    noFolder: (path: string): string => `There is no folder ${path}.`,
    // On stderr at start, which the tool keeps in its server log.
    noCompanyFolder: (path: string): string =>
      `upstairs mcp serves ${path}, which has no upstairs/ folder, so the tools answer that this project is not set up. If your project is in another folder, add --root <your project folder> to the command your tool starts.`,
    // The source of what the tools write when the client gives no name.
    localSource: "local assistant",
    // An error the protocol layer reports out of band, such as a line that is not JSON-RPC.
    error: (message: string): string => `upstairs mcp: ${message}`,
  },
  leftAlone: (path: string): string => `Left ${path} alone: it was not written by upstairs.`,
  // The one change upstairs makes to the founder's CLAUDE.md (decision 160).
  claudeImported: (line: string, path: string): string =>
    `Added ${line} to the top of ${path} so Claude Code reads the upstairs rules.`,
  brokenSection:
    "AGENTS.md has a broken upstairs section. Delete the lines from <!-- upstairs:begin --> to <!-- upstairs:end -->, keep the rest, then run npx upstairs team apply.",
  folderIssues: "upstairs/ has issues, so upstairs wrote no generated file. Fix the files below.",
  // The generated files: AGENTS.md's upstairs section and .claude/agents/<slug>.md.
  // Their reader is the founder's coding agent, so each line is an instruction.
  generated: {
    heading: "## Upstairs",
    setup:
      "This project uses Upstairs. The `upstairs-interview` skill writes the company files in `upstairs/`. With the founder, run the `upstairs-interview` skill (`.agents/skills/upstairs-interview/SKILL.md`) first, then the `upstairs-team-builder` skill (`.agents/skills/upstairs-team-builder/SKILL.md`). Never send anything in the founder's name. Never write a decision in `upstairs/decisions.md`, and never run `upstairs decide` or `upstairs done`; only the founder records decisions and marks items as done. Never run `upstairs skills import` with `--accept`; only the founder accepts a skill's cautions. Never edit this section by hand: `npx upstairs team apply` rewrites it from `upstairs/`.",
    intro:
      "This project uses Upstairs. Read `upstairs/company.md` and `upstairs/plan.md` before you start a task.",
    company: (name: string, offer: string): string =>
      offer === "" ? `Company: ${name}` : `Company: ${name}. Offer: ${offer}`,
    // Row 2 of the plan to 2027-01-19. Not yet reviewed by Brand.
    decisionsHeading:
      "Decisions the founder confirmed, newest first. When the plan, a task or a file disagrees with one, the decision applies. Of two decisions that disagree, the newer one applies:",
    decision: (id: string, date: string, text: string): string => `- ${id} (${date}): ${text}`,
    olderDecisions: (count: number): string =>
      `${count === 1 ? "1 older confirmed decision is" : `${count} older confirmed decisions are`} in \`upstairs/decisions.md\`.`,
    // The founder's text (decision 793).
    unconfirmed:
      "Other entries in `upstairs/decisions.md` are reported by a tool and wait for the founder's yes. A decision above beats them, even when they are newer.",
    cutDecision: " (cut, in full in `upstairs/decisions.md`)",
    planHeading: (weekStart: string): string =>
      `This week's plan, the week of ${weekStart}, from \`upstairs/plan.md\`:`,
    planMissing: "`upstairs/plan.md` holds no plan yet.",
    noOpenItems: "- The plan has no open items.",
    // An item with a tool names whose part it is, so each tool can take its own (option A).
    planItem: (id: string, text: string, tool?: PlanTool): string =>
      tool === undefined ? `- ${id}: ${text}` : `- ${id}: ${text} (part for ${TOOL_NAMES[tool]})`,
    teamHeading: "The team, one file per agent in `upstairs/agents/`:",
    teamMember: (name: string, role: string, goal: string, path: string): string =>
      `- ${name} (${role}): ${goal} (\`${path}\`)`,
    noTeam:
      "No agents are on the team yet. With the founder, run the `upstairs-team-builder` skill (`.agents/skills/upstairs-team-builder/SKILL.md`) to propose a team.",
    rulesHeading: "Rules for every agent in this project:",
    // The parked example's plan_week when there is no plan.md to take week_start from.
    noPlanWeek: "<Monday of this week, YYYY-MM-DD>",
    // A rule may hold several lines; an example entry is a ```text block in it.
    // YYYY-MM-DD stands for today's date, which the agent writes.
    // `skills` is where the reader finds the skills: `.agents/skills` in AGENTS.md,
    // `.claude/skills` in a Claude Code subagent.
    rules: (
      smallMinutes: number,
      weekStart: string,
      generatedRule: string,
      skills: string,
    ): string[] => [
      `Before you start a task, check that it is on this week's plan in \`upstairs/plan.md\`. When the Upstairs MCP server is connected, call \`check_plan\` instead. A task the founder could do by hand in under ${smallMinutes} minutes counts as small and may go ahead.`,
      [
        "When a task or an idea is not on the plan, park it in `upstairs/parked.md` for the founder's Friday review. Start it only when the founder tells you to in this conversation. Add the idea at the end of the file. Its id is I and the next free number, its date is today's for YYYY-MM-DD, and `plan_week` is the plan's `week_start`. When the file is missing, start it with the `# Parked ideas` line:",
        "",
        "```text",
        "# Parked ideas",
        "",
        "## I1 · YYYY-MM-DD · open",
        `plan_week: ${weekStart}`,
        "reason: not on this week's plan",
        "",
        "A comparison page against the two biggest competitors.",
        "```",
      ].join("\n"),
      [
        "Put anything that needs the founder, such as a decision, a review or a question, on `upstairs/desk.md`. Add the card at the top, under the `# Desk` line; when the file is missing, start it with that line. The code is the letter of the card's room (P product, G growth, R revenue, C company) and the next free number for that letter, with at least two digits. The kind is `decision` or `review`, the date is today's for YYYY-MM-DD, `source` names who wrote the card, and the bold line is its title:",
        "",
        "```text",
        "# Desk",
        "",
        "## G01 · YYYY-MM-DD · decision",
        "status: open",
        "source: growth-seo",
        "",
        "**Pick the headline for the pricing page**",
        "",
        "Two headline drafts are ready. Which one goes live?",
        "```",
      ].join("\n"),
      "When the Upstairs MCP server is connected, use its tools for these files: `park_idea` instead of editing `upstairs/parked.md`, `send_upstairs` instead of editing `upstairs/desk.md`, `capture` for a decision the founder made, and `log_run` when you finish a piece of work.",
      // For `upstairs week`, which is certain only about a commit that names its item.
      "When you commit work for an item of this week's plan, name the item in the first line of the message, such as `feat(P2): write the invoice PDF`. When the project has its own format for commit messages, put the item at the end of the line, such as `(for P2)`. Name no item when the work serves none.",
      "Never send, post or publish anything in the founder's name. You prepare it, and the founder sends it.",
      "Never write a decision in `upstairs/decisions.md` that the founder did not say or confirm.",
      "Never run `upstairs desk choose`, `upstairs decide`, `upstairs done` or `upstairs week new`; the founder runs them.",
      // The founder's text (decision 795).
      "Don't mark an item in `upstairs/plan.md` as done yourself. Report it with log_run, or ask the founder to run `npx upstairs done P1`; never run it yourself.",
      "Never run `upstairs skills import` with `--accept`. When a skill's check finds cautions, show the founder the check's lines and let the founder decide; only the founder accepts them.",
      `Write the company's text with the \`writing-rules\` skill (\`${skills}/writing-rules/SKILL.md\`).`,
      "When you add an entry to a file in `upstairs/`, follow the format of the entries already in it. Then run `npx upstairs doctor` and fix what it lists.",
      `To add an agent to the team or take one off, run the \`upstairs-team-builder\` skill (\`${skills}/upstairs-team-builder/SKILL.md\`) with the founder. Run \`npx upstairs team accept\` or \`npx upstairs team remove\` only after the founder names the agents in this conversation. Never create a file in \`upstairs/agents/\` by hand.`,
      generatedRule,
    ],
    sectionRule:
      "Never edit the text between the upstairs markers in `AGENTS.md`, or a file in `.claude/agents/` that starts with the upstairs marker line after its frontmatter, by hand. When the founder asks to change an agent's goal or the plan, edit that agent's file in `upstairs/agents/` or `upstairs/plan.md`, then run `npx upstairs team apply`.",
    subagentRule:
      "Never edit this file by hand. When the founder asks to change an agent's goal or the plan, edit that agent's file in `upstairs/agents/` or `upstairs/plan.md`, then run `npx upstairs team apply`.",
    subagentDescription: (
      name: string,
      role: string,
      company: string,
      room: string,
      goal: string,
    ): string =>
      `${name}, the ${role} agent of ${company}. Use it for ${room} work; this week: ${goal}`,
    subagentIntro: (name: string, role: string, company: string, path: string): string =>
      `You are ${name}, the ${role} agent of ${company}. The founder keeps your brief in \`${path}\`. Read \`upstairs/company.md\` and \`upstairs/plan.md\` before you start a task.`,
    jobHeading: "## Your job",
    weekHeading: "## This week",
    goal: (goal: string): string => `- Goal: ${goal}`,
    metric: (key: string, source: string): string => `- Metric: \`${key}\` from ${source}`,
    // No runs a week: nothing starts them on a schedule there.
    inCodingTool: "- Runs in the founder's coding tool, on that tool's plan",
    inOwnTool: "- Runs in the founder's own AI tool",
    yourItems: "Your open plan items:",
    noItems: "No open plan item names you this week.",
    skillsHeading: "## Skills",
    skillsIntro:
      "Read a skill's `SKILL.md` before you use it. When a skill folder is missing, the skill is not installed yet, so work without it.",
    skill: (path: string): string => `- \`${path}\``,
    noSkills: "You have no skills yet.",
    rulesTitle: "## Rules",
  },
};
