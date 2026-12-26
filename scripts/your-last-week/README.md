# Your last week

One script that shows what got built in your repositories in the last 7 days, held against the three goals you had.

From Upstairs: buildupstairs.com

## Get it

It is one file. Download [your-last-week.mjs](https://github.com/buildupstairs/upstairs/blob/main/scripts/your-last-week/your-last-week.mjs), or run this in your project's folder:

```
curl -fsSLO https://raw.githubusercontent.com/buildupstairs/upstairs/main/scripts/your-last-week/your-last-week.mjs
```

Delete the file when you are done; nothing else is installed.

## Run it

You need git and Node 20 or newer. It is written for macOS, Linux and Windows; so far it has been tried on macOS and Linux.

```
node your-last-week.mjs                      the repository you are in
node your-last-week.mjs ../app ../website    several repositories
```

It first asks for your three goals, one line each. Press enter to skip one. Then it prints:

- per goal, the changes that seem to belong to it, at most three lines each
- the changes that are not on your goals
- goals where it found nothing
- branches with work that is on no main branch (main, master, trunk, or the remote's default branch)
- one line with counts that you can share, if you want to

It matches the words of your goals against commit messages and file names. It can be wrong, so every match says "looks like". General words such as "customer" or "team" do not count on their own, so it misses some work rather than guess. Goals in the language of your commit messages match best.

**Goals with concrete words work better.** Name the thing you change, as your commits would name it:

- Good: "Ship the pricing table". The words "pricing" and "table" stand in few commits other than these.
- Bad: "Finish the script for founders". On our own repository, "script" and "founders" stand in commits that have nothing to do with that goal, so the script counted them as hits.

It counts commits by everyone in the repository that were written in the last 7 days. Merges are left out, and a squash merge can count twice. It does not read work on a detached HEAD, and it does not fetch, so remote branches are as of your last fetch.

## What it never does

- It opens no network connection and sends nothing.
- It writes no file and changes nothing in your repository.
- It starts no program other than git.

It is one file without dependencies, so you can read it before you run it.

## Example output

This is an example with made-up goals and commits.

```
Your last week: 12 changes in the last 7 days, merges left out. A squash merge can count twice.
I guess from commit messages and file names, so every match says "looks like".

Goal 1: Ship the pricing page (6 changes)
  looks like: feat: pricing table [pricing]
  looks like: fix: price rounding [pricing]
  looks like: feat: yearly toggle [pricing]
  and 3 more

Not on your goals (6 changes)
  refactor the logger
  upgrade dependencies
  dark mode for settings
  and 3 more

Nothing that looks like these goals
  Goal 2: Talk to 5 customers

Branches with work that is on no main branch (remote ones as of your last fetch)
  feat/dark-mode: 3 changes

Last week: 6 changes that look like my 2 goals, 6 on something else.
Nothing left your computer. This script read git here and sent nothing.
```
