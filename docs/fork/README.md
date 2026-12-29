# Keeping this fork up to date

The live install is a git checkout that carries the fork's own commits. Never update it in place: merge in a separate worktree, check, then switch.

1. **Back up** any branch that exists only on this machine.
2. **Sync the fork's `main`** with upstream: `gh repo sync sneakygriff/gstack --branch main`, then `git fetch fork` and `git fetch origin`. `main` has no commits of its own. Keep it that way: the pre-push credential scan compares against it.
3. **Merge in a worktree**, on a new branch cut from the live one: `git worktree add ../port-<version> -b skills/port-<version>`, then `git merge origin/main` there. Resolve conflicts in `.tmpl` files and regenerate with `bun run gen:skill-docs --host all`.
4. **Check that nothing was lost**: `bin/gstack-fork-check tree`. It must pass before the merge goes live. Put back what it names. If a change is meant to be gone, run `bin/gstack-fork-check refresh --accept-losses` and commit the new list.
5. **Run the tests**, and merge any commit the live branch gained in the meantime.
6. **Switch the live checkout** to the new branch and run `./setup --pack full`. The last lines say whether a skill went missing.
7. **Refresh the list** whenever the fork gains something: `git add` new files, run `bin/gstack-fork-check refresh`, and commit it.

`/gstack-upgrade` stops on this checkout by design: its fallback resets to upstream, which would remove the fork's skills.

## The checks

| Check | When it runs | What it catches |
|---|---|---|
| `gstack-fork-check tree` | by hand before going live, in the free tests, and at the end of `./setup` | a file the fork added, or a change it made to an upstream file, that is no longer there |
| `gstack-fork-check after-setup` | at the end of `./setup` | a skill that was installed before and is not any more |
| `RESET_REFUSED` in `/gstack-upgrade` | before the reset fallback | commits that a reset would drop |

The list in [must-survive.json](must-survive.json) is generated from git. It holds up to three lines per separate change, so rewording one of those lines makes the check report it; run `refresh` after an intended edit. Generated files are left out, because their templates are on the list. The check proves the text is present, not that it still works. That is what the tests are for.
