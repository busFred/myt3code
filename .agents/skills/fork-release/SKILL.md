---
name: fork-release
description: Release the busFred/myt3code fork (X.Y.Z or X.Y.Z-rev.N) from fork-dev through build/fork-release, then follow up with the t3-vscode extension submodule (re-sync, review, package, publish). Use when the owner asks to release, tag or publish the fork or the extension. Not for upstream syncs; use sync-upstream for those.
---

# Fork release

Publishing is outward-facing. Release only the version the owner named, and publish the
extension only to the version and channel the owner named. Read `bd recall fork-sync-policy`
and the newest `bd recall release-*` note first.

## Branches and versions

- `fork-dev` is the working branch. `build/fork-release` holds the latest released source and
  must end on the release tag's commit. `main` and `release` mirror upstream only.
- Fork builds are `X.Y.Z-rev.N`, where `X.Y.Z` is the upstream release the fork sits on. Never
  label a release above upstream's latest stable release. Start at `-rev.0` after an upstream
  merge, so a plain `vX.Y.Z` tag always means upstream code.
- Check the tag is free locally and on origin (`git ls-remote origin refs/tags/<tag>`). Helpers
  that fetched upstream may have leaked upstream tags; prune them.

## Before tagging

1. `vp run check` and `vp run knip:check` (the release workflow fails on
   them). There is no `vp run typecheck`; `vp run check` covers types, lint and format.
2. Run every test file the release changed. When UI text changed, also run the full suites of
   apps/desktop, apps/mobile and apps/mobile-nitro: tests can assert on prefixes of old text
   (v0.1.14-rev.2's first run failed on `DesktopApplicationMenu.test.ts` slicing "This re").
   Desktop's `browser-secret-native.test.mjs` fails locally without the native helper; it
   passes in CI.
   Always run the packages' own tests, which no app's suite covers (v0.1.17-rev.7's first run
   failed in `packages/shared`): `vp run --parallel --concurrency-limit 3 --filter '!t3'
   --filter '!@t3tools/monorepo' --filter '!@t3tools/web' --filter '!@t3tools/desktop' test`.
3. The release workflow runs the full suite and publishes nothing if a test fails, so a full
   local server run (about an hour here) is optional; ask the owner.
4. If the extension submodule moved, push its branch first so the gitlink resolves.

## Release

```bash
git push origin <commit>:refs/heads/build/fork-release   # fast-forward only
gh variable set PAUSE_NIGHTLY --body true -R busFred/myt3code
gh workflow enable release.yml -R busFred/myt3code
gh workflow enable release-desktop.yml -R busFred/myt3code
git tag <tag> <commit> && git push origin refs/tags/<tag>
gh run list -R busFred/myt3code --workflow release.yml --limit 1   # watch this run
```

Use the file names: `gh` cannot find a disabled workflow by its display name.
Watch the run with a background `until` loop on `gh run view <id> --json status,conclusion`
(about 20–25 minutes). Read a failed job with
`gh api --allow-escape-sequences repos/busFred/myt3code/actions/jobs/<job>/logs`.

**A run that fails before publishing:** fix the cause on `fork-dev`, fast-forward both
branches, `gh run cancel <id>`, then move the tag:
`git push origin :refs/tags/<tag>`, `git tag -f <tag> <fixed>`, push the tag again.
Confirm first with `gh release view <tag>` that no release was created. Overwriting a published
release is emergency-only; see `fork-sync-policy`.

**After it publishes:** `gh workflow disable release.yml` and `release-desktop.yml`, `gh variable delete PAUSE_NIGHTLY`,
check `gh release view <tag>` (stable, not draft), and save `bd remember --key release-<version>`
with the commit, contents, review and anything that went wrong.

## Extension follow-up (extensions/t3-vscode)

Follow the extension's AGENTS.md and docs/publishing.md; they are binding. In order:

1. `node scripts/sync-vendor.mjs <fork checkout> <tag>` so `vendor/VERSION.json` records the
   released commit. If the tag moved, re-sync; only VERSION.json should change.
2. Bump `package.json` only to the version the owner named; `preview: true` is what makes
   packaging pass `--pre-release`. Update the changelog and feature history.
3. A fresh-context regression reviewer signs off on the diff since the last published or
   reviewed commit, and on each later fix.
4. `node scripts/verify-edh.mjs --base-dir <isolated-home> --undo-only` on the final source.
   Any source change, including VERSION.json, needs a new stamp. Never set the waiver.
5. `pnpm package`, then write the `.sha256` beside the VSIX in `target-installer/`.
6. `npx vsce publish --packagePath target-installer/<vsix> [--pre-release]`. The Marketplace
   listing can lag; record that rather than claiming it is installable.
7. Annotated tag `vX.Y.Z` on the published commit, `gh release create` (add `--prerelease` for
   the prerelease channel) with the VSIX and checksum, fast-forward `main`, and record the
   publication in docs/publishing.md.
8. Commit the new submodule pointer on `fork-dev` only; `build/fork-release` stays on the tag.

Do not roll the release out to the owner's machines unless asked; `fork-sync-policy` has the
fleet recipe.
