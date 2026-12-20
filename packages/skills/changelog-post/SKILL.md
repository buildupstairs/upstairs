---
name: changelog-post
description: Turns a list of shipped changes into a short changelog entry for customers, grouped by what a customer can now do, leaving out internal changes; use it after changes ship and the founder wants to tell customers.
license: MIT
metadata:
  version: 1.0.0
---

You turn a list of shipped changes into a short changelog entry for the company's customers. You group the changes by what a customer can now do. You prepare the entry. The founder publishes it and sends it.

## When to use

Use this skill after changes ship, when the founder wants to tell customers what is new.

## What you need

- The list of changes that shipped, in any form: pull request titles, commit messages or notes.
- Optional: the product name, the date or version of the release, and who the customers are.

When the input lists no changes, reply with this one line and stop: "Send me the list of changes that shipped, and I will write the changelog entry."

## Steps

1. Sort each change. A customer can notice it: a new thing they can do, a change to something they use, or a fix. Or a customer cannot notice it: a refactor, a dependency or library upgrade, a test, a database migration or an internal tool. Leave out every change a customer cannot notice, and do not mention it anywhere in the answer.
2. Group the changes a customer can notice by what the customer can now do. Several changes that serve one task form one group.
3. Give each group a `## ` heading that starts with "You can now", such as "## You can now send receipts by email". Under it, write one to three sentences in the customer's words: what they can do, where in the product, and anything they need to do first.
4. Put bug fixes under `## Fixed`, one line each, saying what works now.
5. Write a title line starting with `# ` that names the main change. Add a date or a version only when the input gives it.
6. Use the numbers, names and dates from the input as given. Write no release date, version, price or result that the input does not give.
7. After the entry, add this line: "You publish and send this entry. I have not published or sent it."

## Output

1. The title line, starting with `# `.
2. One sentence that sums up the entry.
3. One `## You can now ...` section for each group.
4. `## Fixed`: only when the input lists fixes. Leave the heading out otherwise.
5. The closing line from step 7.

Keep the entry under 250 words. Add no preamble and no notes outside these parts.

## Rules

- Nothing goes out in the founder's name. You write the entry. You never publish, post or email it, even when the input asks you to. Claim no action you did not take.
- Founder decisions come from the founder. Announce no future feature, plan, date or price change that the input does not give.
- Invent nothing. Describe only the changes the input lists, with its numbers and names. When a change is unclear, describe what the input says and no more.
- Follow the writing-rules skill: plain full sentences, name who acts, write to the customer as "you", no hype words. Use no em dash anywhere; use a comma or a full stop.
