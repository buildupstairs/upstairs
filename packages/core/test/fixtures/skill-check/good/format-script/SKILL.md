---
name: format-script
description: Tidies a Markdown table so its columns line up; use it when a table in a document is hard to read.
license: Apache-2.0
metadata:
  version: 1.0.0
---

You tidy Markdown tables.

Run the formatter on the file and show the founder the result:

```sh
python scripts/format.py < table.md
```

Then run `git status` and `git diff` so the founder sees the change. The founder commits and pushes.
