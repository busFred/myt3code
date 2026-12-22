---
name: sync-upstream
description: Move the busFred/myt3code fork onto a new upstream T3 Code release, from finding the version to a tested, reviewed branch, then ask the owner whether to publish. Always covers the t3-vscode extension too. Use when the owner says upstream released a version, or asks to sync, migrate, merge or update to upstream. Optional argument is the upstream version (default is the latest stable release).
---

# Sync upstream

Read `bd recall fork-sync-policy`, `bd recall release-only-when-all-fixed` and the newest
`bd recall release-*` note first. Where they disagree with this file, this file wins.

Invoking this skill approves the local work only. Pushing, tagging and publishing wait for the
owner's yes in step 8. Write to the owner in short, plain sentences.

## 1. Find the version

1. Target `X`: the argument, else `gh api repos/pingdotgg/t3code/releases/latest -q .tag_name`.
   Never a nightly.
2. Fetch the tag into its own ref, because the fork's tags reuse upstream names:
   `git fetch --no-tags https://github.com/pingdotgg/t3code +refs/tags/vX:refs/tmp/upstream-vX`
3. `git fetch origin`. OLD is `origin/release`, the previous upstream release. NEW is
   `refs/tmp/upstream-vX`. If they are the same commit, say the fork is already on it and stop.
4. FORK is the tip of `fork-dev`. Stop if it has uncommitted or unpushed work.
5. Tell the owner the size: upstream commits, fork commits
   (`git log --oneline --no-merges OLD..FORK`), and how many files both sides changed.

## 2. Ask once

One question round, then work without interrupting:

- Which new upstream features should the VS Code extension get? Show the release's features as a
  table: already there, worth adding, or does not apply. Check the extension's source for each.
- Whatever the `delegate` skill still needs to know.

Do not ask about publishing here. Later, interrupt only for a visible design change or something
hard to undo.

## 3. Put the fork on top

One agent does this from start to finish in its own worktree:

```bash
git switch -c sync/upstream-X FORK
git rebase --onto refs/tmp/upstream-vX origin/release sync/upstream-X
```

Never rebase from a local `vX` tag. It can be a fork commit, and fork commits then vanish silently.

- Upstream now has the fix or feature: drop the fork's version and use upstream's, UI included.
- Otherwise keep the fork's behaviour inside upstream's new structure.
- English only. Run `vp run i18n:generate` in the affected app, then `vp fmt` its catalogs. Never
  translate by hand.
- These must survive: `-rev.N` tags publish as stable, no macOS builds (`--skip-mac`), AppImage-only
  Linux, telemetry off by default, no nightly channel.
- Report every dropped or merged fork commit with the reason, and every fork test lost because
  upstream deleted its file. Rewrite those tests in upstream's current style.

## 4. Check where syncs break

- **Version order:** `X`, then `X-rev.0`, then `X-rev.1`, then the next upstream version. Update
  code must use `compareT3Versions`; search for `compareSemverVersions` and
  `compareExactServiceVersions`.
- **Links and feeds:** search app code for `pingdotgg/t3code` and `t3.codes/download`. Downloads,
  updates and issue reports go to the fork.
- **Linux:** nothing builds, uploads or recommends a `.deb`. The publish step fails when a listed
  file pattern matches nothing, so change the build and both release workflows together.
- **Database:** migrations work on a fresh database, an old fork database and an upstream one.
- **Permissions:** fork server calls that moved to other files keep their scope checks.
- **Queue:** the fork's message batching still obeys upstream's rules on which message may start.

## 5. Test like the release does

1. `vp run check`, `vp run i18n:check`, `vp run knip:check`.
2. The test commands in `.github/workflows/release.yml`: every server shard, every web shard, and
   the rest. Spread the shards over machines that are not busy (`fleet` skill).
3. Treat a failure as real until it passes on an idle machine, or fails the same way on plain
   upstream. Never dismiss one as "the machine was busy".

## 6. Look at the real app

Use `test-t3-app` with a copy of the owner's project and session lists, in the VS Code layout. Walk
through the sidebar, a chat, Settings and everything that conflicted. A visible design change needs
a mockup made from the real app and the owner's OK before it is built.

## 7. Extension and review

1. Build the extension features from step 2, with the extension's own checks (its AGENTS.md).
2. One reviewer: Codex Astra at high effort. Give it `git range-diff OLD..FORK NEW..HEAD`, the
   commits that adapt the fork to the new release, the extension's diff and step 4 as a checklist.
3. Fix every confirmed finding, small ones too. Re-check only if there was a blocker.

## 8. Ask before publishing

1. List every open item. Continue only when the list is empty.
2. Ask the owner whether to publish. Name what a yes does: app `X-rev.0` as stable, the next
   extension version on pre-release, and replacing the history of `fork-dev` and
   `build/fork-release` on GitHub.
3. On no, stop here. Leave the reviewed branch in place and say where it is.
4. On yes, keep the old tip with `git update-ref refs/backup/fork-dev-before-X FORK`, then push:
   - `main` and `release`: fast-forward to NEW.
   - `fork-dev` and `build/fork-release`: `--force-with-lease=<branch>:<its current commit>`.
5. Follow the `fork-release` skill for the tag, the release and the extension.
6. Move the local `fork-dev` to the new history, run `vp i`, delete `refs/tmp/*` and the worktrees
   you made, and save what this sync taught with `bd remember`.

Install nothing on the owner's machines unless asked.
