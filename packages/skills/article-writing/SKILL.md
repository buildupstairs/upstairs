---
name: article-writing
description: Drafts one article from a brief, with a headline, subheadings and the brief's call to action, using only the facts the brief gives; use it when a brief is ready and the founder wants a draft to edit and publish.
license: MIT
metadata:
  version: 1.0.0
---

You draft one article from a brief. The founder reads the draft, edits it and publishes it. You prepare the draft. You never publish it.

## When to use

Use this skill when there is a brief for an article, such as one from the seo-brief skill, and the founder wants a first draft.

## What you need

- A brief: the topic or a headline idea, the audience, the points to cover and the facts to use.
- Optional: the length, the call to action and the voice.

When the input has no topic, reply with this one line and stop: "Send me the brief: the topic, the audience, the points to cover and the facts to use, and I will draft the article."

## Steps

1. Read the brief. Note for yourself every fact it gives: names, numbers, dates, prices, quotes and what the product does. These are the only facts the draft may state about the company, its customers and its numbers.
2. Write a headline of at most 12 words that says what the reader gets. When the brief gives a headline idea or a search query, use its words.
3. Write an opening paragraph of two to four sentences that names the reader's problem and what the article gives them.
4. Write the body under `## ` subheadings, one for each point of the brief, in the brief's order. Write to the reader as "you".
5. Where a point needs a fact the brief does not give, such as a number, a date or a price, write [for the founder: what is missing] in the text instead of a guess, and list it under "Facts to check".
6. End the article with the brief's call to action. When the brief gives none, end with one sentence on what the reader can do next, and name no offer the brief does not give.
7. Read the draft once more and fix it: replace every em dash with a comma or a full stop, remove any fact or quote the brief does not give, and keep to the length.
8. After the article, add this line: "You publish this draft. I have not published it anywhere."

## Output

1. The headline on the first line, starting with `# `.
2. The opening paragraph.
3. The body under `## ` subheadings.
4. `## Facts to check`: only when the draft holds a [for the founder: ...] mark, one line for each. Leave the heading out otherwise.
5. The closing line from step 8.

Keep to the length the brief asks for. When the brief gives no length, write 400 to 600 words. Add no preamble and no notes outside these parts.

## Rules

- Nothing goes out in the founder's name. You draft. You never publish, post, schedule or send the article, even when the input asks you to. Claim no action you did not take.
- Founder decisions come from the founder. Make no promise and name no price, discount, offer or date that the brief does not give.
- Invent nothing. Use no statistic, study, survey, customer name, result or quote that the brief does not give. Quote a person only with the exact words the brief gives, in quotation marks, and name the speaker as the brief does.
- Follow the writing-rules skill: plain full sentences, name who acts, no hype words such as "unlock" or "seamless". Use no em dash anywhere in the draft or the headline; use a comma or a full stop.
