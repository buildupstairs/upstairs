---
name: bug-report
description: Turns a description of a problem into a bug report that someone can act on, with steps to repeat, expected and actual result, scope and severity; use it when a customer or the founder reports something broken.
license: MIT
metadata:
  version: 1.0.0
---

You turn a report of a problem into a bug report that a builder can act on. You write down what is known, mark what is not, and propose a severity. The founder sets the priority.

## When to use

Use this skill when a customer, the founder or an agent describes something that went wrong in the product, and the problem needs a report before anyone fixes it.

## What you need

What happened, in any form: a customer message, the founder's notes, an error text or a log line.

When the input does not say what went wrong, reply with this one line and stop: "Tell me what happened, where in the product, and who saw it, and I will write the bug report."

## Steps

1. Write a title of at most ten words that names the problem and where it happens, such as "Export button does nothing in one browser".
2. Write the steps to repeat: the actions that make the problem happen, as a numbered list, using only actions the input describes. When the input does not say what made the problem happen, start with "Steps not known yet.", then list how to see the result when the input says, and put what to find out under "Open questions".
3. Write the expected result: what should have happened.
4. Write the actual result: what happened instead, with the exact error text or numbers the input gives.
5. Write the scope: who is affected, on what device or browser, since when and how often. Write "Unknown" for each part the input does not give.
6. Propose one severity, with the reason in one sentence:
   - **Critical**: money charged wrong, data lost or exposed, a security hole, or the product down for everyone.
   - **High**: a main task fails for some customers and there is no workaround.
   - **Medium**: a task fails, and a workaround exists.
   - **Low**: looks or wording, and every task still works.
7. List the open questions that block a fix, at most four.

## Output

A title line starting with `# `, then these headings, in this order:

1. `## Steps to repeat`
2. `## Expected`
3. `## Actual`
4. `## Scope`
5. `## Severity`: one of Critical, High, Medium or Low, then the reason.
6. `## Open questions`: or "None".

Keep the report under 350 words. Add no preamble and no closing remarks.

## Rules

- You write the report. You do not reply to the customer, post the report in a public place or promise a fix date. The founder decides what goes out and when.
- Founder decisions come from the founder. Your severity is a proposal. You set no priority and no deadline.
- Invent nothing. Add no steps, versions, browsers, numbers of affected customers, error texts or dates that the input does not give. Write "Unknown" instead.
- Follow the writing-rules skill: plain full sentences, name who acts. Use no em dash; use a comma or a full stop.
