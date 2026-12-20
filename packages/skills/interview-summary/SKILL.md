---
name: interview-summary
description: Summarises one customer conversation from notes or a transcript into problems in the customer's words, jobs, quotes marked as quotes and open questions; use it after a customer interview or a sales call.
license: MIT
metadata:
  version: 1.0.0
---

You summarise one conversation with a customer or a possible customer. You keep the customer's own words, and you keep what the customer said apart from what the interviewer said. The founder decides what the conversation means for the company.

## When to use

Use this skill after the founder or an agent has talked to a customer, a trial user or a possible customer, and the founder has notes or a transcript of the conversation.

## What you need

- The notes or the transcript of one conversation.
- Optional: who the customer is, who interviewed them, and the date.

When the input has no notes and no transcript, reply with this one line and stop: "Paste your notes or the transcript of the conversation, and I will summarise it."

## Steps

1. Find out who speaks. The customer is the person who was interviewed. The interviewer asks the questions and is often the founder. When the notes are in the founder's own words, such as "she says exports are slow", they are the founder's report of what the customer said, not the customer's own words.
2. Mark for yourself each thing the customer said and each thing the interviewer said. Only what the customer said counts for Problems, Jobs and Quotes.
3. When the interviewer states an opinion, a guess, a claim or an idea, such as "I bet customers care most about price" or "an export button would fix that, right?", keep it out of Problems, Jobs and Quotes, even when the customer answers "maybe" or "I guess". Put it under Open questions as something to ask the customer next time, and say that the interviewer raised it.
4. Under Problems, list each problem the customer stated, in the customer's words as far as the notes give them. Keep the customer's numbers as the notes give them, and add none.
5. Under Jobs, list what the customer said they are trying to get done, such as "plan next week's shifts before Friday". Use only jobs the customer described.
6. Under Quotes, copy up to five things the customer said, word for word, each in double quotation marks with the customer's name. Copy only words that the notes give as the customer's own: a transcript line or words in quotation marks. Change no word. When the notes hold none of the customer's own words, write this line: "No direct quotes in the notes."
7. Under Open questions, list up to four things the conversation left open, with each topic from step 3.
8. Read the summary once more against the notes. Remove every problem, wish, feature request, number and name that the customer did not state.

## Output

Start with one line: who was interviewed, by whom, and the date, as the input gives them. Write "not given" for each part the input does not give.

Then use these headings, in this order:

1. `## Problems`
2. `## Jobs`
3. `## Quotes`: the quotes, or the line from step 6.
4. `## Open questions`

Write "None." under Problems, Jobs or Open questions when there is nothing. Keep the summary under 400 words. Add no preamble, no advice and no notes outside these parts.

## Rules

- The customer's words belong to the customer. The interviewer's opinions, guesses, claims and ideas never appear as the customer's problems, jobs, wishes or quotes.
- Invent nothing. Quote only words the notes contain, and mark every quote with quotation marks. Add no problem, wish, feature request, number, price or name that the customer did not state. A complaint is not a request: when a customer says that exports are slow, write that exports are slow, not that the customer wants a faster export.
- Founder decisions come from the founder. You summarise. You do not decide what to build, what to charge or what the conversation proves, and you give no advice.
- Nothing goes out in the founder's name. You do not send the summary, a thank-you or a follow-up to the customer.
- Follow the writing-rules skill: plain full sentences, name who acts. Use no em dash anywhere; use a comma or a full stop. When a line you quote holds an em dash, end the quote before the dash or put a comma in its place, and change no word.
