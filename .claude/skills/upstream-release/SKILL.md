---
name: upstream-release
description: "Check upstream OpenMausBot for commits worth taking, report them, then cherry-pick the ones Akbar chooses and install the fork's server package on bb-1 on a go. Use when Akbar says check upstream, asks for an upstream commit, fix, feature or release, or wants the fork's server package installed on bb-1."
---

# Upstream picks

This fork stays on its own line and takes single upstream commits. A pick
lands on `main`, then bb-1 installs the server package built from it on mb-0.
Nothing updates by itself. The check part only reports. The pick part runs
only on Akbar's go.

## Check

Change nothing in this part: no pick, no checkout, no service restart.

1. Run `git fetch upstream --tags`. When Akbar names commits, go to step 2
   with those. Otherwise list what is new:
   - Find the last pick with
     `git log --format=%B main | grep -oE 'Taken from upstream [0-9a-f]+' | head -1`.
     `OLD` is the first release that holds it:
     `git tag --contains <sha> --sort=creatordate | head -1`.
   - Read the release notes of every tag after `OLD`:
     `gh release view <tag> -R milind-soni/OpenMausBot --json body -q .body`.
   - Choose the changes that help Akbar's bots, desktop app or iPhone app,
     and find each one's commit. Leave out those already on `main`.
2. Read bb-1's version (read the `device-fleet` skill first):
   `ssh bb-1 'grep -E "\"(version|personalCommit)\"" ~/Documents/OpenMausBot/app/lib/node_modules/openmausbot/package.json'`.
   `personalCommit` is the fork commit the package was built from. A package
   without it is an official one.
3. For each commit, dry-run the pick:
   `git merge-tree --write-tree --name-only --merge-base=<sha>^ main <sha>`.
   The first line is the result tree; the `CONFLICT` lines name the files.
   Leave out the conflicts on test files: Pick step 1 removes those files.
4. List what each commit needs that the fork lacks: an earlier upstream
   commit, each `import` its diff adds that does not resolve on `main`, and
   each package it adds to `package.json`.
5. Read [`docs/personal-bot-panel.md`](../../../docs/personal-bot-panel.md),
   [`docs/personal-sidebar.md`](../../../docs/personal-sidebar.md) and
   [`docs/personal-one-chat.md`](../../../docs/personal-one-chat.md) when the
   commit touches a file they list. Their "Merging an upstream release"
   sections say how to place an upstream change. Then check from the result
   tree that the fork's own changes in those files still work, because a pick
   without conflicts can still undo one.

Done when every commit has a verdict: clean, needs work, or cannot apply.

### Report

Keep it brief, in this order:

1. **Versions:** the fork's last pick, the newest upstream release and bb-1's
   version.
2. **Picks**, one proposal each in Akbar's proposal layout: what the commit
   does for him or his bots, with an example, and whether he needs to change
   anything. The Cost line names conflicts, commits it depends on, and every
   new package with its license.
3. **Layout decisions:** what you decided, each with its before/after picture
   and the fork choice behind it.
4. **Not worth taking:** one line that groups the rest.

### Judge, don't ask

Akbar wants decisions, not questions about code he doesn't know. Before
you put anything to him, find the reason behind the fork's own change:
read the fork commit that made it (`git log --no-merges --format='%h %s%n%b' main --not --remotes=upstream --tags -- <file>`)
and its row in the doc. Then decide:

- The fork changed it on purpose and upstream's change would undo that
  purpose: keep the fork's version.
- The fork's version only exists to match something upstream has now
  changed: follow upstream, or find a fix that keeps both working, such as
  the fork's whole-row `SwitchRow` serving upstream's new switches.
- Upstream adds something new: place it the way the fork placed similar
  things (labelled cards, rare items in Advanced or their own page, debug
  tools off the panel).

Before you tell Akbar a fact about his data, such as which bots are in a
department, read the field's name from the code's type. Then print one
record's keys on bb-1. Treat an empty result as a wrong query until a
second read confirms it.

Ask Akbar only when no fork choice or doc line points either way, and the
choice changes what his bots do, not just where a row sits. Even then,
explain it first and give your pick.

Akbar doesn't know upstream's code, so a name like "Inspector" or
"`HeavyBotRow`" means nothing to him on its own. Every UI change you
mention (a new row, a moved card, a size or radius) gets a before/after
picture:

- Build a self-contained HTML mockup in a temp folder outside the repo,
  using the real English strings from `src/locales/en.json` and real sizes.
- Show it with `html_preview`, then `html_render`, next to the question it
  explains.
- Put "before" (the fork today) and "after" (your pick) side by side.
  Mark new rows, and label any row that shows only in some cases.
- Say in one sentence what the new thing does for him, with an example.
- State that it is a mockup drawn from the code, not a screenshot.

Stop there and wait for the go.

## Pick

A go covers every step below for the picks Akbar chose, including the layout
decisions. Stop only at step 4, for Akbar's OK.

1. **Take each pick on a branch.** From `main`, run
   `git switch -c chore/upstream-picks`, then `git cherry-pick -n <sha>`. Run
   `.claude/skills/upstream-release/drop-upstream-tests.sh`, which removes
   every test file the branch did not have, because this fork keeps only tests
   for code it changed. Bring back a test it removed only when it covers such
   code. In a conflict, keep the fork's line and upstream's change, and record
   a layout decision in the doc's file table.
2. **Commit** each pick alone, so Akbar can drop one. End the body with
   `Taken from upstream <sha>.`
3. **Verify** each pick: run the tests named after its files and
   `scripts/testing/file-size-ratchet.test.ts`. After the last pick, run
   `corepack pnpm test`, `corepack pnpm typecheck` and `corepack pnpm lint`.
4. **Show it:** run `corepack pnpm dev:personal` and wait for Akbar's OK on
   the changed screens. `dev:personal` talks to bb-1's current server, so a
   screen that needs the new server shows only after step 7.
5. **Land it:** fast-forward `main` to the branch. Do not push unless Akbar
   asks.
6. **Build and test the server package.** Run
   `corepack pnpm package:personal-server`; it prints the tarball's path.
   Install it into an empty folder on mb-0 and start it on its own data
   folder, home and a free port:

   ```sh
   T=$(mktemp -d) && mkdir $T/home $T/data
   npm install --global --prefix $T/prefix release/npm/openmausbot-<version>.tgz
   HOME=$T/home $T/prefix/bin/openmausbot serve --port <free port> --data-dir $T/data --no-pair
   ```

   `curl http://127.0.0.1:<free port>/api/health` must answer
   `{"app":"openmausbot","version":"<version>"}`. Stop that server and
   remove `$T`.
7. **Install on bb-1** (read the `device-fleet` skill first). Check it is
   idle: `ssh bb-1 'systemctl --user status openmausbot --no-pager'` shows
   only the two `node` processes. A `claude` or `codex` child means a bot is
   mid-turn. Search only the process tree, because the unit's
   `claude-auth.conf` drop-in line also says "claude":
   `systemctl --user status openmausbot --no-pager | sed -n "/CGroup/,/^$/p" | grep -E "[├└]─[0-9]+ .*(claude|codex)"`. Wait and check again; after two busy checks, ask Akbar. Then
   copy the tarball to `~/Documents/OpenMausBot/packages/` as
   `openmausbot-personal-<commit>.tgz` and run on bb-1:

   ```sh
   source ~/.nvm/nvm.sh
   B=~/Documents/OpenMausBot
   S=$B/backups/$(date +%F-%H%M)-before-<commit>
   mkdir -p $S
   systemctl --user stop openmausbot
   cp -p $B/data/bots.json $B/data/routines.json $B/data/webhooks.json $B/data/messages.db* $S/
   npm install --global --prefix $B/app $B/packages/openmausbot-personal-<commit>.tgz
   systemctl --user start openmausbot
   ```

   Then confirm the version and `personalCommit` from Check step 2,
   `systemctl --user is-active openmausbot`, and
   `curl -s http://127.0.0.1:8799/api/health` answering `{"app":"openmausbot"}`.
   Compare each automation's `enabled` in `routines.json` and `webhooks.json`
   with the copies in `$S`: a restart must not switch one on or off. Mira's
   mail relay keeps a push it could not deliver and resends it with the next
   one, so a stop of a few seconds loses no mail.
8. **If the start fails,** read `journalctl --user -u openmausbot -n 50`,
   then install the previous tarball from `packages/` with the same `npm
   install` line and start the service. Copy the files in `$S` back only when
   the log names a data file the old server cannot read. Report what
   happened. `openmausbot@<version>` from npm is the official package, the
   last fallback: it ignores the fork's server changes.
9. **Install MausBot:** run `corepack pnpm package:personal --install` and
   confirm the running MausBot window shows the change. If
   `electron/resources/speech-helper.swift` changed in a pick, run
   `corepack pnpm build:speech` first: `package:personal` otherwise copies
   the old helper out of the installed app.
10. **Try new bot tools:** use each one once through Test Bot 1 and Test Bot 3.
    bb-1's Chrome lays pages out differently from mb-0's, so a browser test
    that passes on mb-0 can still fail there.

Never touch bb-1's other services: the Gmail relay and its tunnel, the
watch timers and `otp-cleaner`.
