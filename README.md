# gstack

**gstack is a set of commands for your coding agent. One questions your idea before you build it, one reviews your changes, and one opens a pull request that says what was checked.**

It's for people who build with Claude Code, Codex CLI or [another coding agent](docs/hosts.md). It's free and MIT-licensed, made by [Garry Tan](https://x.com/garrytan), President & CEO of [Y Combinator](https://www.ycombinator.com/).

## Start

Open Claude Code, Codex CLI or [Capy](https://capy.ai) and say:

```text
Install gstack from https://github.com/garrytan/gstack
```

Then go to a branch with changes you haven't pushed and run `/review`. In Codex CLI, type `$` instead of `/`.

## Three commands to start with

These commands are called skills. gstack has more, but these three are enough to begin.

- **`/office-hours`: before you build.** It asks about your idea one question at a time, offers two or three ways to do it, and writes a design doc. It doesn't write code.
- **`/review`: when you have changes.** It reads everything on your branch, uncommitted work included. It fixes the bugs it can prove and asks you when a fix is a design choice. It doesn't commit or push.
- **`/gstack-ship`: when you're ready.** It merges the base branch into yours, runs your tests, checks the docs, pushes and opens the pull request, which says what was tested and how to undo the change. Merging is up to you.

![The gstack loop: /office-hours writes a design doc, /autoplan writes the plan and asks for your approval, your agent builds, /review looks for serious bugs and fixes what it can prove, your agent tests the app and fixes what breaks, and /gstack-ship opens a PR that shows what was checked. In Claude Code, a guard checks shell commands along the way.](docs/images/gstack-loop.svg)

## What a review looks like

We added pages to the order list of a small demo shop and planted a bug. The tests passed. Then we ran `/review` ([the change and the full answer](docs/example-review.md)):

```text
Pre-Landing Review: 3 issues (1 critical, 2 informational)

[CRITICAL] src/orders.js:7 - page 1 skipped the 20 newest orders. Fixed.
  Pages count from 1, but the offset was page * PAGE_SIZE.
  A customer with 5 orders saw none.

[INFORMATIONAL] test/orders.test.js:7 - the rewritten test lost its key checks. Open.
  It still passes if I put the page bug back.

[INFORMATIONAL] src/server.js:14 - page isn't validated. Open.
  ?page=abc gives no orders.

Your call
1. The dropped test checks:  A) Restore them (recommended)  B) Keep the test as is ...
2. A bad page value:         A) Return a 400 (recommended)  B) Fall back to page 1
```

## What we know about this version

Checked on v1.116.1.0, December 28, 2026:

- **It's small until you use it.** The default install adds ten skills and an updater. Together they add 753 tokens to a new Claude Code session ([every skill's size](docs/context-bill.md)). A skill's full instructions load when it runs.
- **The command guard catches most destructive commands, if you're there to answer.** On v1.115.0.0, in [a replay of 254,322 agent commands](https://github.com/garrytan/gstack-evals/blob/main/wiki/board/2026-12-25-geva-990-destructive-guard-v1-115-0-0/README.md) it caught 931 of 948 destructive ones and wrongly questioned or blocked 0.39% of the harmless ones. With nobody there to answer (`claude -p`, the Agent SDK), it mostly just warns: it blocked 5 of the 948. The guard was improved on this same set, so that's no forecast for new commands. Since then it asks about more deletes outside your project. We haven't repeated the replay.
- **The skills did what their instructions say** in all 58 release checks on Claude Opus 5.6 ([57 in the full run](https://github.com/garrytan/gstack/actions/runs/52369972654), [the last one](https://github.com/garrytan/gstack/actions/runs/52374139790) after we repaired the check itself). That doesn't tell you whether they make your agent's work better.

To find out, we compare gstack with the same model working without it, publish the losses too, and delete what loses. No skill has shown a clear benefit on Opus 5.6 yet, and no new test is running right now.

| On Claude Opus 5.6 | Compared with no gstack |
|---|---|
| `/review` | Unclear, for this version and for v1.115.0.0. Numbers below. |
| `/gstack-ship` | [No benefit shown](https://github.com/garrytan/gstack-evals/blob/main/wiki/board/2026-12-26-geva-994-plain-opus-shipping-result.md). Plain Opus 5.6 got 9 of 11 tricky branches right in all three tries. That left too little room to improve, so we didn't run the skill. |
| `/plan-eng-review`, `/autoplan` | Not compared on this version. In November, on Opus 5.5, an older version [made no clear difference](https://github.com/garrytan/gstack-evals/blob/main/wiki/board/2026-11-23-geva-543-eng-review-planted-results/README.md) on 64 real bugs, against a plain review of the plan. |
| `/plan-ceo-review`, `/office-hours` | Not compared on this version |
| `/qa` | Tie: as many planted bugs found, at about twice the cost. **Removed.** |
| `/design-review` | Loss: the plain request gave better pages for less money. **Removed.** |

**The `/review` numbers,** against the same model simply asked for a review:

- **This version** (tested at `712b5085`, with small fixes since): on 19 pull requests, `/review` [found 35 serious problems](https://github.com/garrytan/gstack-evals/blob/main/wiki/board/2026-12-26-geva-995-repaired-review-against-plain-opus/README.md) that running code could prove, for $1.33 each time. One plain review found 25 for $0.46, four together 44 for $1.84. Against those four, the result is unclear. `/review` said it repaired 29 of its 35, and none of those showed up again.
- **v1.115.0.0:** on 11 other pull requests with a proven serious bug, [both caught the same 7](https://github.com/garrytan/gstack-evals/blob/main/wiki/board/2026-12-26-geva-991-review-v1-115-0-0-against-plain-opus/README.md). That `/review` averaged $9.36, the plain review $0.58. That's too few cases to rule out a difference.

[What we removed, the numbers, and what to ask instead](docs/cut-skills.md) · [Results for older versions, wins and losses](https://github.com/garrytan/gstack-evals#results-at-a-glance)

## What else you get

- **A check on shell commands.** In Claude Code, gstack asks before commands such as `rm -rf src` or `DROP TABLE` and refuses a force-push to `main`. It can miss some, so keep your backups. `/freeze` also keeps edits inside one folder.
- **Planning.** `/autoplan` turns a request into one plan for you to approve. `/plan-ceo-review` questions the product, `/plan-eng-review` finds in the code what the plan forgot.
- **Optional skills** for design, browsers, iOS, deploys and more. See [all skills](docs/skills.md) and [how to add them](docs/install.md#skill-packs-core-default-and-opt-in-packs).
- **Several agents at once,** with `/captain`, on [your own machine](docs/captain-without-capy.md) or on [Capy](capy/README.md). Our own numbers, from older versions, are in the [four-week audit](docs/research/2026-12-four-week-factory-audit.md).

## Install by hand

<details>
<summary>Commands, requirements and what setup changes</summary>

If you're an agent installing gstack, run the command for the tool you're in. Add `--yes` to `./setup` when nobody can answer questions.

```bash
# Claude Code
git clone --branch stable --single-branch --depth 1 https://github.com/garrytan/gstack.git ~/.claude/skills/gstack && cd ~/.claude/skills/gstack && GSTACK_UPDATE_CHANNEL=stable ./setup

# Codex CLI
git clone --branch stable --single-branch --depth 1 https://github.com/garrytan/gstack.git ~/gstack && cd ~/gstack && GSTACK_UPDATE_CHANNEL=stable ./setup --host codex

# Capy
git clone --single-branch --depth 1 https://github.com/garrytan/gstack.git /tmp/gstack-bootstrap && bash /tmp/gstack-bootstrap/capy/bootstrap.sh
```

**You need** [Git](https://git-scm.com/) and [Bun](https://bun.sh/) v1.4.2+, plus [Node.js](https://nodejs.org/) on Windows. Setup refuses Bun older than 1.3.3, and `--yes` lets it install Bun for you. macOS and Linux are fully supported, Windows [only the basics](docs/support-tiers.md).

**In Claude Code, setup:**
- links the ten core skills and `/gstack-upgrade` into `~/.claude/skills/`. Updates come from [tested releases](docs/install.md#which-updates-you-get);
- adds two hooks to `~/.claude/settings.json`: the command check, and one that closes gstack's session log when you stop. `--no-destructive-guard` and `--no-timeline-stop-hook` turn them off ([all hooks](docs/install.md#hooks-that-setup-registers)).

**If you add the browser skills** (`~/.claude/skills/gstack/setup --add-include browse`), put this in your project's `CLAUDE.md`:

```
## gstack
Use /browse from gstack for all web browsing. Never use mcp__claude-in-chrome__* tools.
```

</details>

[Everything about installing](docs/install.md) · [Claude Code plugin](docs/claude-plugin.md) · [Uninstall](docs/uninstall.md)

## What this fork adds

This is [sneakygriff/gstack](https://github.com/sneakygriff/gstack), a fork of [garrytan/gstack](https://github.com/garrytan/gstack). To install it, clone its newest `skills/port-*` branch (`main` is a plain copy of upstream) and run `./setup --pack full`: the fork's skills are in the opt-in `dev-tools` pack, so a bare `./setup` leaves them out.

| Skill | What it does |
|-------|--------------|
| `/plan-deliverables` | Authors per-milestone acceptance criteria, each paired with a validating test (the deliverable), and bakes them into the plan. |
| `/autobuilder-loop` | Drives an already-approved plan, spec or backlog to completion unattended: model-routed subagents per milestone, review gates and Docker verification. Claude Code only. |

`/plan-ceo-review`, `/plan-eng-review` and `/plan-devex-review` also end with the outside-voices advisory panel (`/plan-design-review` offers it, and `/review` adds it when it calls a second model): independent second opinions from other AI vendors, tallied into one recommendation that never blocks.

Updating from upstream without losing any of this: [docs/fork/README.md](docs/fork/README.md).

### Token cost and small repos

Every skill invocation loads its `SKILL.md` plus a shared preamble: about 3,600 tokens for the median skill and up to about 19,000 for the heaviest ([context bill](docs/context-bill.md)). Sections load only when a run reaches them, so skipped phases cost nothing.

That overhead is **fixed per invocation**; it does not scale down with your codebase. On a large project it amortizes to noise. On a very small repo (a few hundred lines) a heavy skill can read more instruction text than source code. For small or throwaway projects, prefer the lighter skills (`/review`, `/context-save`) over the full pipelines (`/autoplan`, `/gstack-ship`), or use your agent directly and reach for gstack when the plan, review, ship loop is worth the structure. Power users can rebuild with `bun run gen:skill-docs --explain-level=terse` to strip the style guidance from the generated files.

## Troubleshooting

Run `~/.claude/skills/gstack/bin/gstack-doctor`. It's free and prints a fix for each problem it finds. On other agents, `./setup --status` prints its path. Every message is explained in [troubleshooting](docs/troubleshooting.md).

## Privacy

A new install counts how gstack is used, without your name or an ID for you or your computer. Setup tells you before anything is sent, asks first in Europe, and `gstack-config set telemetry off` turns it off. If you already had gstack, your setting stays as it was. When another model gives a second look, your code or plan goes to Codex or Claude Code under your own login. One setting turns that off. [Details](docs/privacy.md).

## More

[Your first sprint](docs/tutorial-first-sprint.md) · [Why gstack](docs/why-gstack.md) · [Architecture](ARCHITECTURE.md) · [Contributing](CONTRIBUTING.md) · [Changelog](CHANGELOG.md) · [All docs](docs/README.md)

**We're hiring.** Want to ship real products at AI-coding speed and help harden gstack? Come work at YC in San Francisco: [ycombinator.com/software](https://ycombinator.com/software).

MIT licensed. Free forever.
