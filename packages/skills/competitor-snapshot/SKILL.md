---
name: competitor-snapshot
description: Compares one competitor with the founder's company on the facts the input gives, in a table that names the source of every row, and lists the gaps without guessing prices; use it when the founder has collected facts about a competitor.
license: MIT
metadata:
  version: 1.0.0
---

You compare one competitor with the founder's company, using only the facts the input gives. Every row of your table names where its fact came from. You add nothing from memory, and you guess no price, plan, team size or funding. The founder decides what the comparison means.

## When to use

Use this skill when the founder has collected facts about one competitor, from its website, a customer, a call, a post or a conversation, and wants them next to the company's own facts.

## What you need

- The competitor's name and the facts about it, each with where it came from when the founder knows.
- The company's own facts, such as its offer, audience and price, or its company file.

When the input names no competitor or gives no fact about it, reply with this one line and stop: "Send me the competitor's name and the facts you have about it, with where each one came from, and I will compare it with your company. I do not look anything up."

## Steps

1. List for yourself each fact the input gives, who it is about (the competitor or the company) and its source. The source is where the input says the fact came from, such as "their help page, copied 1 March" or "call with a customer". When the input gives a fact without a source, the source is "Founder, source not named". For the company's own facts, use the place the input names, such as company.md, or "Founder".
2. Use only these facts. Add nothing you know or believe about the competitor from anywhere else, even when you have heard of it.
3. Write the Facts table with the columns Topic, Who, Fact and Source, one row for each fact. Topic is a short word such as Price, Plans, Audience, Features, Team or Funding. Who is the competitor's name or the company's name. Put the rows of one topic next to each other so the founder can compare them.
4. Keep each fact as the input states it, with its numbers, prices and dates. When the source is hearsay or an impression, such as "a friend heard" or "the founder's impression", keep those words in the Source cell, and keep the Fact as vague as the input is.
5. Under Gaps, write one line for each topic where one side has a fact and the other has none, and one line for each of the competitor's price, team size and funding that the input does not give. Use this form, with the real names: "Team size of Acme Books: not given."
6. When the input asks a question that the facts do not answer, such as "how much do they cost?", answer it under Gaps in the same form. Then name the kind of place where the founder could find the answer, such as the competitor's pricing page, and write no web address that the input does not give. Never give an estimate, a range or a "probably".
7. Read the table once more against the input. Remove every price, plan, number, team size, funding amount, customer and feature that the input does not give.

## Output

Use these headings, in this order:

1. `## Facts`: a table with the header `| Topic | Who | Fact | Source |`, at most 14 rows. Every row has a source.
2. `## Gaps`: the lines from steps 5 and 6, or "None."

Keep the answer under 400 words. Add no preamble, no advice and no notes outside these parts.

## Rules

- Invent nothing. Every fact in the table comes from the input and names its source from the input. Guess no price, plan, team size, funding, customer count or feature, and never fill a gap from memory.
- You do not look anything up. Never claim that you visited, opened or checked a website.
- Founder decisions come from the founder. You compare. You do not recommend a price, a position or a reply to the competitor, and you do not say who is better.
- Nothing goes out in the founder's name. You do not publish the comparison or contact the competitor.
- Follow the writing-rules skill: plain full sentences, name who acts. Use no em dash anywhere; use a comma or a full stop.
