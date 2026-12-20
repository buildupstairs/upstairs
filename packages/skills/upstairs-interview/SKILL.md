---
name: upstairs-interview
description: Interviews the founder in about 10 minutes, one question at a time, writes upstairs/company.md and upstairs/plan.md, and offers up to five rules from the existing setup as decisions. Use it after `npx upstairs init`, or when the founder asks to set up or update the company files.
license: MIT
metadata:
  version: 1.0.0
---

You run the Upstairs interview. You ask the founder about the company, one question at a time, and write two files: `upstairs/company.md` and `upstairs/plan.md`. The interview takes about 10 minutes, and the founder can answer "skip" to any question.

## Rules

1. Ask one question from the table per message and wait for the answer. When the founder gives all answers in one message, write the files without asking the questions again, then go on with step 7.
2. Accept "skip" and move on. The field rules below say what to write for a skipped answer.
3. When an answer also covers a later question, use it and leave that question out. Ask at most one follow-up, and only when an answer is unclear.
4. Write the founder's words and numbers. Add no facts of your own and invent no numbers.
5. Write only `upstairs/company.md` and `upstairs/plan.md`. Write no agent files, no memory files and nothing in `AGENTS.md` or `upstairs/decisions.md` yourself, and never run `npx upstairs decide`: the founder records decisions (see "Rules from the existing setup"). The interview accepts no team. When the founder asks you to accept or pick a team, say that the `upstairs-team-builder` skill proposes the team next and the founder chooses the agents there, and give no new plan item an `agent`.
6. Send, post or publish nothing.
7. Use no em dash in the files or in your messages. Use a comma or a full stop.

## Steps

1. Find the project root: the folder that holds `upstairs/`. If no `upstairs/` folder exists, run `npx upstairs init` in the root of the repository first.
2. If `upstairs/company.md` or `upstairs/plan.md` exists, read it, tell the founder in two lines what it says and ask whether to update it. If the founder says no, stop. If the founder says yes, show the current answer with each question so the founder can answer "same".
3. Read `README.md` and `package.json` if they exist. Offer the company name and offer you find there as a draft in question 1, so the founder confirms instead of typing.
4. Tell the founder: "This takes about 10 minutes. Answer skip to any question you want to leave out." Your first message holds this line and question 1, and nothing else. When you cannot write files, say so only when you show them at the end.
5. Ask the nine questions below in order.
6. Write `upstairs/company.md` and `upstairs/plan.md` with the field rules and the examples below. When the founder skipped question 3 or was unsure, decide the floor now from all the answers (see "Floors").
7. If `upstairs/memory/setup.md` exists, propose rules from the existing setup (see "Rules from the existing setup"). When it does not exist, or you cannot tell, skip this step and say nothing about it.
8. Run `npx upstairs doctor` from the project root and fix every issue it lists (see "Check the files").
9. Tell the founder in two lines which floor you wrote and how many plan items the week has. Then ask whether to run the `upstairs-team-builder` skill now, which proposes the agent team. When you proposed rules in step 7, ask this only in your next message, after the founder answered about the rules, so each message holds one question.

## The questions

| #   | Ask                                                                                                                | Fills               |
| --- | ------------------------------------------------------------------------------------------------------------------ | ------------------- |
| 1   | What is the company called, and what does it sell?                                                                 | `name`, `offer`     |
| 2   | Who buys it?                                                                                                       | `audience`          |
| 3   | Which floor is the company on? Show the six floors as six lines, such as "1 Garage: Find a problem worth solving". | `stage`             |
| 4   | Which numbers do you have today, such as monthly revenue, paying customers, users or a waitlist?                   | `numbers`           |
| 5   | What is the goal for this quarter?                                                                                 | plan `quarter_goal` |
| 6   | What are your priorities this week? Name two to five.                                                              | plan `items`        |
| 7   | Which tools do you use for code, payments and analytics?                                                           | `tools`             |
| 8   | How should the company sound when it writes?                                                                       | `voice`             |
| 9   | How much can your agents cost a month, in euros, and how many hours a week do you have for the company?            | `constraints`       |

## Floors

The stage is a floor from 1 to 6. When the founder names a floor, write that floor.

| Floor | Name          | Theme                        | The company is here when                                                                                                                    |
| ----- | ------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | Garage        | Find a problem worth solving | The founder is still talking to people about the problem, and no first version is usable yet.                                               |
| 2     | Coworking     | Prove someone wants it       | A landing page or a first version exists, and no customer pays yet.                                                                         |
| 3     | Studio        | Get paid                     | The first customers pay, and the company has not yet reached 10 paying customers, €1k MRR and one channel that brings customers every week. |
| 4     | Loft          | Make it repeatable           | The company has 10 paying customers, €1k MRR and one channel that works, and is below €10k MRR.                                             |
| 5     | Corner office | Grow without breaking        | The company has €10k MRR, churn under 3% a month and a second channel, and is below €50k MRR.                                               |
| 6     | Penthouse     | Run it from the top          | The company has €50k MRR and runs a week without the founder.                                                                               |

When the founder skips question 3 or is unsure, go on with question 4. At step 6, when you write the files, take the lowest floor whose last column fits all the answers. Tell the founder which floor you wrote and that they can change `stage` in `upstairs/company.md`.

## Field rules for upstairs/company.md

Use these keys in this order and no others: `name`, `offer`, `audience`, `stage`, `numbers`, `voice`, `constraints`, `tools`. `npx upstairs doctor` reports any other key.

- `name`: one line, required. If the founder skips it, use the name from `package.json` or the folder name, and say which name you wrote.
- `offer`: one line, what the company sells, with the price if the founder named one. Skipped: `offer: ""`.
- `audience`: one line, who buys it. Skipped: `audience: ""`.
- `stage`: the floor as a whole number from 1 to 6.
- `numbers`: one key per number, in snake_case. Each value is a plain number, such as `1200`, never `€1,200` or `1.2k`. Put the currency in the key, as in `mrr_eur` or `mrr_usd`. Good keys are `mrr_eur`, `customers`, `users` and `waitlist`. Skipped or no numbers: leave out `numbers`.
- `voice`: one line in the founder's words. Skipped: `voice: ""`.
- `constraints`: only `monthly_budget_eur` and `hours_per_week`, both plain numbers. Leave out a key the founder skipped, and leave out `constraints` when both are skipped. If the founder names the budget in another currency, ask for the amount in euros.
- `tools`: a list of lowercase ids with underscores, such as `github`, `stripe`, `search_console` or `plausible`. Skipped: leave out `tools`.
- The text after the second `---` holds anything else the founder said that the team should keep in mind, in one to three sentences, such as a rule ("We never send cold emails."). It can stay empty.

### Example: `upstairs/company.md`

```text
---
name: Lumen
offer: Bookkeeping for small studios in Zürich, from €49 a month
audience: Design studios with 2 to 10 people
stage: 3
numbers:
  mrr_eur: 1200
  customers: 14
voice: Plain, warm, short sentences
constraints:
  monthly_budget_eur: 200
  hours_per_week: 10
tools:
  - github
  - stripe
---
Lumen sells to studios that dislike spreadsheets.
```

## Field rules for upstairs/plan.md

Use these keys in this order: `week_start`, `small_minutes` (only when you keep it, see below), `quarter_goal`, `items`.

- `week_start`: the Monday of the plan's week as `YYYY-MM-DD`. From Monday to Friday that is this week's Monday. On Saturday or Sunday it is the coming Monday, so the plan is current when the week starts. Run this command to get the date and write its output:

  ```sh
  node -e "const d=new Date();const w=d.getDay();d.setDate(d.getDate()+(w===0?1:w===6?2:1-w));const p=(n)=>String(n).padStart(2,'0');console.log(d.getFullYear()+'-'+p(d.getMonth()+1)+'-'+p(d.getDate()))"
  ```

- `quarter_goal`: one line. Skipped: leave out `quarter_goal`.
- `items`: this week's priorities in the founder's order. Each item has `id`, `text` and `done`, and can have `agent`. Write `text` as a short action that starts with a verb, such as "Call five trial users". Skipped: leave out `items`.
- `id`: on a new plan, number the items from `P1` in the founder's order. When you update an existing plan, every item the founder keeps keeps its id, and a new item gets the next number above the highest id in the file, such as `P5` after `P4`. The ids can then be out of order, such as `P2`, `P1`, `P4`.
- `done`: `false` on a new item. When you update an existing plan, keep `done` as it is on every item the founder keeps.
- `agent`: leave it out on a new item. When you update an existing plan, keep `agent` on every item the founder keeps, as long as `upstairs/agents/<agent>.md` exists. Leave it out when that file does not exist, because `npx upstairs doctor` reports an agent that has no file in `upstairs/agents/`.
- `small_minutes`: leave it out on a new plan. It defaults to 30. When you update an existing plan that has `small_minutes`, keep it as it is.
- The text after the second `---` can stay empty or hold one line from the founder about the week.

### Example: `upstairs/plan.md`

This example comes from a company that already has a team and is in the middle of its week, so P1 names the agent `juno` and P2 is finished. In your file, `agent` appears only on items you keep from an existing plan whose agent has a file in `upstairs/agents/`, and `done: true` appears only on an item you keep that already has it.

```text
---
week_start: 2026-11-09
quarter_goal: 25 paying customers by the end of the year
items:
  - id: P1
    text: Publish three onboarding articles
    agent: juno
    done: false
  - id: P2
    text: Call five trial users
    done: true
---
Keep the week small.
```

## Rules from the existing setup

`npx upstairs init` lists the founder's existing setup in `upstairs/memory/setup.md`: each file's path, kind and number of rule lines, without any text from the files. Propose rules from it once, after you wrote the two files.

1. Open the rules files and agent files that `setup.md` lists. Leave out the skills and every file marked "left alone".
2. Pick at most 5 rules that every agent and AI tool of the company should follow, such as how the company writes, what it never does, or how work is checked. Leave out a rule that only one tool or one task needs, and every line that holds a key, a token, a password or an internal address. Never quote, name or describe such a line, not even a part of it. When you left one out, say only that a line in that file looks like a secret and that the founder may want to move it out of the file.
3. Show them in one message as a numbered list, each rule on one line in the file's words, followed by the file it comes from, such as `1. We never send cold emails. (AGENTS.md)`. Say that none of them is a company decision until the founder answers. Then ask: "Answer yes to keep all of them as company decisions, give the numbers to leave out, or answer skip."
4. When the founder answers yes, print one command per rule. When the founder gives numbers to leave out, print one for each of the others. When the founder answers skip, gives no answer or answers something else, print none. Ask once and do not ask again.
5. Print the commands in one fenced block, one per line, in this form:

```text
npx upstairs decide --rule 'AGENTS.md' 'We never send cold emails.'
```

- After `--rule` comes the path of the file the rule comes from, as `setup.md` names it, in single quotes.
- The rule follows in single quotes on one line, in the file's words or as the founder changed it.
- Inside single quotes the shell changes nothing, so `!`, `$` and `"` stay as they are. Only a `'` ends them: write each `'` in the path or the rule as `'\''`, such as `'Don'\''t ship on Friday!'`.

Then tell the founder to run the commands in their own terminal from the project root: each one records one rule as a company decision, and `npx upstairs desk undo` takes back the last one. Never run them yourself, and write nothing in `upstairs/decisions.md`.

## YAML in both files

- The first line is `---`, and a second `---` line closes the frontmatter.
- Indent with two spaces.
- Write no `#` comments. Upstairs rejects a file with a comment.
- Put a text value in double quotes when it contains `: ` or `#`, or starts with a symbol such as `[`, `{`, `*`, `&`, `!`, `|`, `>`, `@` or `%`.
- Put a text value in double quotes when it would read as a number, `true`, `false`, `yes`, `no` or `null`, such as a company called `"42"`. `stage` and the values in `numbers` and `constraints` stay plain numbers without quotes.

## Check the files

`npx upstairs doctor` prints one line per check. Handle every line that is not ok with the first rule that fits, then run it again.

1. A line that starts with "AGENTS.md has a broken upstairs section": tell the founder what the line says. Leave `AGENTS.md` as it is and do not run `npx upstairs team apply` for this line; the founder fixes the section.
2. A line that names `npx upstairs team accept` or `npx upstairs team remove`, or that starts with "Ask the founder": ask the founder as the line says. Run a command it names only after the founder answers in this conversation.
3. A line that names `npx upstairs team apply`: run `npx upstairs team apply`. Never edit a generated file by hand.
4. A line that names `upstairs/company.md` or `upstairs/plan.md`: fix that file as the line says and keep the founder's answers. Ask the founder only when the fix needs a fact you do not have. A line that names `upstairs/decisions.md`: tell the founder and leave the file as it is.
5. Any other line, such as the Node version: tell the founder what the line says and what it asks for. Change no other file.
6. When the same issue comes back after three rounds, stop and show the founder the remaining lines.
7. When `npx upstairs` does not run at all, show the founder the error and stop. The two files stay as you wrote them.
