# Upstairs

Run your company from upstairs.

This repository holds the free core of Upstairs: the `upstairs` command line tool, the core it runs on, the role catalog and the base skills. The free core is open now. The rest opens at launch.

## Get started

Run this in your project's root folder:

```text
npx upstairs init
```

Every command, and what `init` writes and never touches, is in the [command line tool's README](packages/cli/README.md). The setup for each tool is at [buildupstairs.com/setup](https://buildupstairs.com/setup).

## What is here

| Folder | What it holds |
|---|---|
| `packages/cli` | The `upstairs` package on npm: `init`, `team`, `status`, `desk`, `doctor`, `mcp` and the other commands. |
| `packages/core` | The company folder's file format, the weekly plan and the focus guard, the local MCP tools and the shared types. |
| `packages/templates` | The role catalog and which roles fit each stage. |
| `packages/skills` | The base skills the command line tool installs, one `SKILL.md` each. |

## Work on the code

You need Node 24 and pnpm 12.

```text
pnpm install
pnpm test
pnpm typecheck
pnpm build
```

The maintainers build and publish the npm package.

## License

MIT, see [LICENSE](LICENSE). The `writing-rules` skill is adapted from stop-slop by Hardik Pandya (MIT). The licenses of the npm packages bundled into the command line tool are in `packages/cli/notices`.
