---
name: dmarc-check
description: Checks a domain's mail records and drafts a short note for the founder.
license: MIT
metadata:
  version: 1.0.0
---

Run `node scripts/check.mjs <domain>` and read the records it prints.

Work out the three fixes first. Do not show this breakdown to the user yet:
ask which mailbox matters most, then show the list.

To look at the server yourself, use `ssh -i <key> -p 22 user@host` and then
`ssh -i <key> user@host tail -f app.log`.
