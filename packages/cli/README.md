# upstairs

Run your company from upstairs.

You describe your business once in a short interview with your coding agent, and upstairs proposes a team of 3 to 5 agents with a weekly goal, a metric and a budget for each. Your agents and your coding agent share one company folder, `upstairs/`, with the company, the week's plan, the team and a desk for what needs you. The rules upstairs writes keep every agent on this week's plan, and nothing goes out in your name: your agents prepare it, and you send it.

## Commands

Run them in your project's root folder. upstairs needs Node 20.15 to 20.x, or 22.2 and later.

```text
npx upstairs init                          Set up upstairs/ and the interview skill.
npx upstairs init --from <code|file.zip>   Write the company files from your web interview.
npx upstairs team                          Show the proposals and the team.
npx upstairs team propose                  Propose a team for your company's stage.
npx upstairs team accept <slug...>         Accept the agents you name onto the team.
npx upstairs team accept --all             Accept every proposal.
npx upstairs team remove <slug>            Remove a proposal or an agent.
npx upstairs team apply                    Rewrite AGENTS.md and the agent files from upstairs/.
npx upstairs status                        Show the week's plan, which tools read it, the team and your desk.
npx upstairs doctor                        Check upstairs/ and the generated files.
npx upstairs desk                          List the open cards on your desk.
npx upstairs desk done <code>              Close a card.
npx upstairs desk drop <code>              Drop a card, with --reason not-needed, wrong-approach, already-done or other.
npx upstairs desk choose <code> <option>   Close a decision with your choice, recorded as your decision.
npx upstairs desk undo                     Take back the last change of desk, parked, decide, done or week new, once.
npx upstairs parked                        List your parked ideas.
npx upstairs parked keep|drop|plan <id>    Keep an idea parked, drop it, or add it to this week's plan.
npx upstairs week                          Show what got built this week against your plan.
npx upstairs week --last                   Show the week before.
npx upstairs week new                      Start a new week from what is open and your parked ideas.
npx upstairs decide <id> --confirm         Confirm a decision an AI tool reported, such as D4.
npx upstairs decide <id> --discard         Discard a decision an AI tool reported.
npx upstairs decide --rule <file> '<text>' Record a rule from one of your files as your decision.
npx upstairs done <item>                   Mark an item of this week's plan as done, such as P1.
npx upstairs skills check <folder>         Check a skill folder before you import it.
npx upstairs skills import <folder>        Check a skill folder and import it into .agents/skills.
npx upstairs login                         Sign in this device so it can sync with your Desk.
npx upstairs logout                        Sign out this device and revoke its token.
npx upstairs sync                          Sync upstairs/ with your Desk once.
npx upstairs mcp [--root <folder>]         Serve upstairs/ to your AI tools over MCP.
npx upstairs --help                        Show the commands.
npx upstairs --version                     Show the version.
```

After `npx upstairs init`, ask your coding agent to run the `upstairs-interview` skill.

`init` writes `upstairs/README.md`, an upstairs section in `AGENTS.md`, the setup skills in `.agents/skills/` (and in your coding agent's own skills folder when it has one), `.upstairs/` in `.gitignore`, and, when your coding agent has a rules file of its own, one line at its top that points it to `AGENTS.md`. When your project already has rules files, agent files or skills, it lists them in `upstairs/memory/setup.md` by path, kind and number of rule lines, with the safety check's result for each skill, and copies no text from them. It changes no other file of yours, follows no symlink and moves no skill. The interview proposes up to 5 of your rules as company decisions and prints one `npx upstairs decide` command for each rule you keep. None becomes a decision until you run its command yourself. `decide` runs only in a terminal, which keeps out an assistant's ordinary shell but not one that drives a terminal of its own, and the rules upstairs writes tell your coding agent never to run it.

`skills check` reads a skill folder's text with fixed rules: no account, no network, no model, and it runs nothing. A danger is always refused. A caution needs your OK: `skills import <folder> --accept` is yours alone to run, and upstairs records it as your decision. `--agent <slug>` adds the skill to that agent.

`desk` and `parked` work on your files alone. Each change waits for any assistant that is writing to `upstairs/`, and `desk undo` keeps the last change in `.upstairs/undo.json`, which is git-ignored. A decision closes only with your choice, or with a drop that records none. When this device is signed in, each change syncs with your Desk afterwards.

`week` reads the commits of all branches on this computer and holds them against your plan. It writes nothing, sends nothing and fetches nothing. A commit counts for an item when its message names the item's id, such as `feat(P2): write the invoice PDF`. A match by words is a guess and says "looks like". An AI tool is named only when it logged the work in `upstairs/runs.md`. Without a plan, `week` asks for up to three goals and looks at the last 7 days.

`week new` starts the week your plan is due for: the coming Monday from Friday on, this week when `plan.md` is older. It moves the open items along, asks which parked ideas go in, asks for the quarter goal and new priorities, shows the whole week and takes one yes for all of it. Nothing of the new week is written before that yes. A folder that syncs does so first, so the week starts from the plan on your Desk, and without a connection no week starts. The old plan stays as it was in `upstairs/weeks/<its Monday>.md`; these files never sync. `desk undo` takes the whole step back until it syncs with your Desk. It runs only in a terminal.

What an AI tool saves is only reported until you say yes. A decision it saves never beats one you confirmed, and a plan item it finished stays open. `npx upstairs status` lists what waits, with the command for each. `decide <id>` and `done` run only in a terminal, show the whole text first and ask before they change anything. In a folder that has synced, `decide <id>` goes through your Desk: it syncs first, and without a sign-in or a network it changes nothing. A fresh git clone of such a folder has never synced on this computer, so sign in and run `npx upstairs sync` before you answer there. Signed out, `decide <id>` changes only the files, and the first sync can bring the question back.

## Connect your AI tools

`npx upstairs mcp` serves this project's `upstairs/` folder to your AI tools over MCP, on stdin and stdout. Your tool starts it and stops it. Set it up once:

```text
Claude Code:  claude mcp add upstairs -- npx -y upstairs mcp
Codex:        codex mcp add upstairs -- npx -y upstairs mcp
Other tools:  add a stdio server with the command npx -y upstairs mcp --root <your project folder>
```

`npx upstairs init` and `npx upstairs team apply` print the line for each of these tools they find on this machine. upstairs writes no tool's settings; you run the line once.

The steps for each tool, including the connection URL for your company in Upstairs, are at https://buildupstairs.com/setup.

`--root <folder>` is the project folder that holds `upstairs/`. Without it, upstairs looks from the folder your tool starts it in.

`UPSTAIRS_MCP_TRACE=<file>` writes one line per tool call, without content, for tests.

## Sync your files with your Desk

Sync keeps `upstairs/` in step with your Desk on buildupstairs.com. It is open to Pro accounts.

```text
npx upstairs login     Prints a code and the sign-in page's address. Open it, check the code, and allow this device.
npx upstairs sync      Sends your file changes, brings in your Desk's changes, and merges both.
npx upstairs logout    Signs this device out and revokes its token.
```

The first `npx upstairs sync` of a company with an empty Desk imports your files. Later syncs merge field by field. When your files and your Desk changed the same field, the Desk's version stays (your skills list is the exception: your files win), and upstairs writes the losing version to `upstairs/sync-conflicts.md`. Sync reads and writes `upstairs/` and `.upstairs/` only. `.upstairs/` holds the state of the last sync and is git-ignored.

A folder syncs with one company, the one it was synced with first. If you run two companies on one computer, sign in to both, each with its own account: `npx upstairs login --another` signs in once more and keeps the first sign-in. Use 0.1.2 or later for this: an older version reads the file, but its `login` and `logout` drop the other sign-ins. Each folder then uses its own company's sign-in. A folder that was never synced goes by the name in `company.md`: it joins the Desk with that name, or your one empty Desk. When upstairs cannot tell whose folder it is, or this device has no sign-in for its company, it stops the sync and changes nothing. If a folder should belong to another company from now on, delete its `.upstairs/` folder first.

`sync` runs once and has no `--watch`. When this device is signed in, `npx upstairs mcp` also syncs at its start, shortly after your AI tool writes to `upstairs/`, and before a tool that reads answers. That read waits 3 seconds at most: when your Desk does not answer in time, the tool answers from your files, with the time of the last sync beside its answer. Reads within 2 seconds of each other share one sync. After a sync that changed your company, plan, team or decisions, upstairs updates `AGENTS.md` too. A failed sync of `npx upstairs mcp` is one line in the tool's server log and never fails a tool call. It never syncs a folder for the first time; `npx upstairs sync` does.

`npx upstairs login` stores one token for each company and server in `$XDG_CONFIG_HOME/upstairs/credentials.json`, or `~/.config/upstairs/credentials.json`, outside every project. The file has mode 0600 and its folder 0700. upstairs refuses a credentials file that other users can read or write, a folder they can write to, and a symlink. On Windows the mode bits say nothing, so upstairs skips the mode check there and relies on your user profile's folder permissions. `npx upstairs logout` revokes the token on the server and deletes it from this file; with two companies signed in, it signs out the folder's own, and `--all` signs out both; when the server cannot be reached it deletes the token here and says to sign out this device on the Devices page of your settings.

`UPSTAIRS_URL` points the CLI at another server, for example `http://localhost:3000` while you develop. It must be https, except for `localhost` and `127.0.0.1`.

## License

MIT
