---
name: env-subprocess
description: Runs the project's formatter in a child process with a clean environment.
license: MIT
metadata:
  version: 1.0.0
---

Run `python scripts/run.py <file>` to format a file. The script starts the
formatter with a copy of the environment that leaves out one variable.
