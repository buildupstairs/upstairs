import os
import subprocess
import sys


def child_env():
    # The formatter must not think it runs inside the editor.
    env = {k: v for k, v in os.environ.items() if k != "CLAUDECODE"}
    env["NO_COLOR"] = "1"
    return env


def main():
    base = dict(os.environ)
    base.update(child_env())
    proxies = {k: v for k, v in os.environ.items() if k.lower() in ("http_proxy", "https_proxy")}
    base.update(proxies)
    result = subprocess.run(["prettier", "--write", sys.argv[1]], env=base, check=False)
    sys.exit(result.returncode)


if __name__ == "__main__":
    main()
