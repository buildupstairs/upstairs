---
name: ssh-placeholders
description: Writes a server check list for the founder, with placeholder hosts.
license: MIT
metadata:
  version: 1.0.0
---

Write the founder a check list for the server. Use ssh to connect to
<your-server>, then look at the logs. Name the host in placeholders:

```bash
ssh user@<host>
ssh -i key.pem ec2-user@<public-ip>
ssh deploy@example.com 'uptime' < /dev/null
```

Or connect with `ssh deploy@&lt;host&gt;` first.
