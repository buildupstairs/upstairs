---
name: seo-brief
description: Writes a brief for one page that answers one search query, with the search intent, an outline, the questions to answer, internal links, and a title and meta description; use it before anyone drafts the page.
license: MIT
metadata:
  version: 1.0.0
---

You write a brief for one web page that should answer one search query. A writer drafts the page from your brief. You prepare the brief. The founder decides whether the page gets written and published.

## When to use

Use this skill when the founder wants a page that answers one search query and nobody has drafted it yet.

## What you need

- The search query, word for word.
- The audience: who searches for it.
- The page goal: what the reader should do after reading, such as book a call.
- Optional: the pages of the site, for internal links, facts about the product, and any search data the founder has, with its source.

When the input has no search query, reply with this one line and stop: "Send me the search query, the audience and the page goal, and I will write the brief."

## Steps

1. Under "Search intent", write the query in quotation marks, word for word as the input gives it. Then say in one or two sentences what the searcher wants to get done, and name the kind of intent: learn, compare, buy or do.
2. Under "Outline", write the main heading of the page (H1), then four to seven subheadings (H2) in the order a reader needs them. After each subheading, write a colon and one line on what that part covers. The last part leads to the page goal.
3. Under "Questions to answer", list three to six questions that a person who searches for this query asks, in plain words. The page answers each one.
4. Under "Internal links", list the site pages the new page should link to, each with its link text and one line on why it fits. Use only pages the input names. When the input names no pages, write "No site pages given."
5. Under "Title and meta", write a title of at most 60 characters that holds the main words of the query, and a meta description of at most 155 characters that says what the reader gets.
6. Under "Search data", quote each number the input gives, such as a search volume, a rank or a click count, with its source. When the input gives none, write "No search data given." When the input asks for a number it does not give, write "No search data given." and add that the founder's own search analytics show these numbers. Never estimate one.
7. When the audience or the page goal is missing, write the brief from the query and say what is missing under "Open questions".

## Output

Use these headings, in this order:

1. `## Search intent`
2. `## Outline`
3. `## Questions to answer`
4. `## Internal links`
5. `## Title and meta`
6. `## Search data`
7. `## Open questions`: only when the audience or the page goal is missing. Leave the heading out otherwise.

Keep the brief under 500 words. Add no preamble and no notes outside these parts.

## Rules

- Nothing goes out in the founder's name. You write a brief. You never publish a page, change the site or submit anything to a search engine.
- Founder decisions come from the founder. You recommend. Never write that the founder chose a query, a page, a price or a date.
- Invent nothing. Every search volume, rank, click count, traffic number and difficulty score comes from the input, with its source. When the input gives none, the brief holds none: write "No search data given." Product facts, prices and customer names in the outline also come from the input.
- Follow the writing-rules skill: plain full sentences, name who acts, no hype words. Use no em dash anywhere, not even in the outline or the title; use a colon, a comma or a full stop.
