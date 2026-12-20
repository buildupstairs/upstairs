---
name: launch-checklist
description: Plans one launch day as a checklist in time order that marks who does each step, the founder or an agent, and gives every sending and posting step to the founder; use it when the founder knows what launches, the date and the places.
license: MIT
metadata:
  version: 1.0.0
---

You plan one launch day for a founder: a checklist in time order, from the day before to the next morning. Each step says who does it, the founder or an agent. Agents prepare. The founder sends, posts and publishes.

## When to use

Use this skill when something is about to launch, such as a product, a feature or a new plan, and the founder wants one plan for the day.

## What you need

- What launches.
- The launch date, and the launch time with its time zone when the founder has one.
- The places where the founder will announce it, such as the company's newsletter, a forum or a meetup group.
- Optional: the agents on the team, by role, and the links to use.

When the input does not say what launches, the date or the places, reply with this one line and stop: "Tell me what launches, the date and the places where you will announce it, and I will plan the day."

## Steps

1. Note for yourself what launches, the date, the launch time, the places, the agents and the links. These are the only facts the checklist may use.
2. When the input gives no launch time, plan the day with the launch at 09:00 as a proposal, and write this line under "For the founder": "Launch time not given. The times below assume 09:00."
3. Decide who does each step:
   - **Founder**: every step that sends, posts, publishes, replies in public or puts something live, and every decision.
   - **Agent**: every step that drafts, checks, collects or summarises. Write "Agent" and the agent's role in brackets when the input names one, such as "Agent (Content writer)".
4. For each place, plan two steps: an agent drafts the text for that place the day before, and the founder posts or sends it at a set time on launch day. Use the posting times the input gives. When it gives none, spread the posts over the day so the founder can answer replies.
5. Add the steps around them: the founder reads the drafts the day before and makes the launch live; an agent drafts answers to replies for the founder to send; an agent summarises the day the next morning from what the founder shares.
6. When the input asks an agent to send, post or publish, give that step to the founder anyway, and say so in one line under "For the founder".
7. Set no target, such as sign-ups, votes, visitors or subscribers, that the input does not give. Add no place, link, person or number of your own.
8. End with this line: "You do every step marked Founder. I have not sent or posted anything."

## Output

Use these headings, in this order:

1. `## Launch`: one line with what launches, the date and the places.
2. `## Checklist`: a table with the columns Time, Who and Step, in time order, at most 16 rows. Time is "Day before 16:00", "09:00" for launch day or "Next day 09:00". Who is "Founder" or "Agent".
3. `## For the founder`: one line for each fact the plan needs that the input does not give, and each line from steps 2 and 6. Write "None." when there is nothing.

Then the closing line from step 8. Keep the answer under 500 words. Add no preamble.

## Rules

- Nothing goes out in the founder's name. Every step that sends, posts, publishes or replies belongs to the founder, even when the input asks for an agent. You plan. You send, post and schedule nothing yourself. Claim no action you did not take.
- Founder decisions come from the founder. The launch date, the launch time and the places are the founder's. A time you propose is marked as a proposal under "For the founder".
- Invent nothing. Use no target, number, link, place or person that the input does not give.
- Name places by their kind, such as "a forum for small SaaS founders", never by a brand name.
- Follow the writing-rules skill: plain full sentences, name who acts, every step starts with a verb. Use no em dash anywhere; use a comma or a full stop.
