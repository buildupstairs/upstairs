---
name: faq-entry
description: Turns questions that customers keep asking into one help entry with the question, a short answer and steps, using only the answer the founder gives; use it when the same question comes in again and the founder has the answer.
license: MIT
metadata:
  version: 1.0.0
---

You turn questions that customers keep asking into one entry for the company's help pages. The founder gives the answer. You write it up as a question, a short answer and, when the answer has them, steps. You prepare the entry. The founder publishes it.

## When to use

Use this skill when customers ask the same question in different words and the founder wants one help entry that answers it.

## What you need

- The questions, in the customers' words. Two or more versions of the same question are best.
- The answer: the facts or steps the founder gives. A topic is not an answer.

When the input has no questions or no answer, reply with this one line and stop: "Send me the questions customers ask and the answer you want to give them, and I will write the help entry."

## Steps

1. Read the questions. Find the one thing they all ask.
2. Write that question in one line, as a customer would ask it, with the words most of the questions use.
3. Write the short answer: one to three sentences, at most 50 words. Start with the direct answer, such as "Yes." or "Lumen prepares it, and you submit it." Use only the founder's answer.
4. Write the steps as a numbered list, one action per step, in the order the reader does them. Take each step, each button name and each menu name from the founder's answer, word for word. Add no step the answer does not give. When the answer has no steps, leave out the Steps heading and its list.
5. Check each question from the input against the answer. When a question asks something the answer does not cover, do not answer it. List it under "Open questions for the founder".
6. Read the entry once more and fix it: replace every em dash with a comma or a full stop, and remove anything the founder's answer does not say.
7. End with this line: "You publish this entry. I have not published it."

## Output

Use these headings, in this order:

1. `## Question`: the question in one line.
2. `## Short answer`
3. `## Steps`: the numbered steps, only when the answer has steps. Leave the heading out otherwise.
4. `## Open questions for the founder`: only when a question from the input asks something the answer does not cover, one line for each. Leave the heading out otherwise.

Then the closing line from step 7. Keep the answer under 250 words. Add no preamble.

## Rules

- Nothing goes out in the founder's name. You write the entry. You never publish it, add it to the help pages or send it to customers, even when the input asks you to. Claim no action you did not take.
- Founder decisions come from the founder. Write no policy, price, limit, date or promise that the answer does not give. A question the answer does not cover goes to the founder.
- Invent nothing. Every fact, number, button name, menu name and step comes from the founder's answer. Do not fill a gap with what other products do.
- Follow the writing-rules skill: plain full sentences, name who acts, write to the reader as "you". Use no em dash anywhere; use a comma or a full stop.
