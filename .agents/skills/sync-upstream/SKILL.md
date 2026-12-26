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
- Upstream changed a file the fork deleted (a web or desktop translation catalog, or the skills
  `contribution-triage`, `launch-video` and `record-feature-clip`): delete it again.
- `AGENTS.md`: ours is always the base, so keep ours on a conflict. Then read
  `git diff OLD NEW -- AGENTS.md` and take over only what affects this fork: changed commands, new
  safety rules, moved or renamed files. Write it in our file's short style. Skip phone apps,
  translations, nightly, pull request rules and upstream's own text. Check that every document our
  file points to still exists. The report lists what was taken and what was skipped.
- Run every check in "Owner decisions a sync must never undo" below.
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

1. `vp run check`, `vp run knip:check`.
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

## Owner decisions a sync must never undo

Upstream brings these back. After the rebase, run each check from the repo root, fix what differs,
and paste the output into the report. A renamed file or test means finding the new name and
updating the check here, not skipping it.

**One machine list, driven by the owner's app:** no server decides who belongs to "My machines",
and only the client that started a removal finishes it by itself. A machine is the owner's only
once they confirmed it, never because it gives the app every right. Once on one device is enough: the
desktop app on another computer follows the list its own computer holds, and a browser never does.
Computers are always listed; phones and other sign-ins are folded away. Expect both
files, the rule, and no route or RPC in the server that names a machine list. While other machines are
known and no list is confirmed, every settings page says that nothing is shared (`MineNotice`), also
after "Not now", and ⋯ stays beside each setting. Expect a passing test:

```bash
ls apps/web/src/settingsWindow/machines/{machineRemoval,sharedRemovals}.ts
git grep -n 'export const countsAsMine' -- apps/web/src/state/ownMachines.ts
git grep -nE 'my-machines|myMachines|machineRemoval' -- apps/server/src packages/contracts/src
vp test run apps/web/src/state/ownMachines.test.ts
```

**Sending skills to all machines:** only a person can press it, and the app that sent it finishes
machines that were off; no machine makes another one run something. Codex's copies that nobody edited
are replaced and don't show under "My own skills". Expect no line from the first command, the method
set from the second, and passing tests:

```bash
git grep -nE 'agentFiles(Send|CheckSend|UpdatePlugins)|SkillSend|PluginUpdate' -- apps/server/src/mcp apps/server/src/cli apps/server/src/peer
git grep -n 'PERSON_ONLY_METHODS' -- apps/server/src/auth/RpcAuthorization.ts
vp test run apps/server/src/agentFiles apps/server/src/auth/RpcAuthorization.test.ts apps/web/src/settingsWindow/agentFiles/send/openSends.test.ts
```

**English only:** no web or desktop catalogs, no catalog scripts, the line in `AGENTS.md`. Expect
one line, from `AGENTS.md`:

```bash
git ls-files 'apps/web/src/i18n/translations' 'apps/desktop/src/i18n/translations' scripts/i18n-check.ts
git grep -nE 'i18n:(check|generate|translate)' -- '*package.json' .github scripts
grep -n '^- English only' AGENTS.md
```

**Settings apply everywhere, with differences:** the type check fails until each new upstream setting
is sorted in `everywhereSettingLists.ts`. A setting that decides what runs, what agents may do or
what is deleted is `power`: no connected machine may reach the others through the app. Shortcuts are
kept by operating system, and an update must not count as an edit of `keybindings.json`. Expect
passing checks and tests:

```bash
vp run check packages/shared/src/everywhereSettingLists.ts
vp test run packages/shared/src/everywhereSettings.test.ts apps/web/src/settingsWindow/everywhere/appCopy.test.ts apps/server/src/keybindings.test.ts
```

**Settling pauses repeating checks:** settling a thread (by a person, an agent or a merged or closed pull
request) or archiving it holds back the interval and fixed-time tasks that wake it, and reopening it
lets exactly those go on. The inactivity rule and a quiet run settle without pausing. Upstream lets
tasks wake every settled thread. Expect passing tests:

```bash
vp test run apps/server/src/scheduledTasks/ScheduledTaskService.settling.test.ts apps/server/src/orchestration-v2/ThreadSettlementService.test.ts
```

**Agents may set a scheduled task's gate script:** upstream leaves `gateScript` out of `schedule_task`.
Here it is in, behind the check in `saveAsAgent`; no other path may save one for an agent. A gate that
cannot run lets a run start after three skips. If upstream adds the field itself, keep our check.
Expect passing tests:

```bash
vp test run apps/server/src/mcp/OrchestratorMcpService.schedules.test.ts apps/server/src/scheduledTasks/ScheduledTaskService.interval.test.ts
```

**Settings are a window of their own, one set of pages:** the desktop app opens a separate window,
a browser a separate tab, and upstream's `/settings/*` pages only lead there. The test fails for each
setting upstream added: give it a row in `settingsWindow/registry/`, or a reason in
`droppedSettings.ts`. Expect passing tests and one line:

```bash
vp test run apps/web/src/settingsWindow/registry.test.ts apps/web/src/settingsWindow/openSettings.test.ts apps/desktop/src/window/SettingsWindow.test.ts
grep -n 'beforeLoad: redirectSettingsEntry' apps/web/src/routes/_chat.settings.tsx
```

**Settings open at once:** never the splash. The desktop app keeps the next settings window ready,
hidden; it shows in no taskbar, talks to no other machine and never keeps the app running. Expect two
lines:

```bash
git grep -nE 'yield\* settingsWindow.prepare;|data-boot-window="settings"\]:not' -- apps/desktop/src apps/web/index.html
```

**Usage → Tokens and Cost are one low page** (`UsageOverview.tsx`): a line of totals, a chart half as
high, thin bars by type, and providers with their models in one table, over the full width. Upstream's
changes to its larger page in `UsagePage.tsx` go in there; no figure may get lost. Expect one line:

```bash
git grep -n '<UsageOverview$' -- apps/web/src/components/usage/UsagePage.tsx
```

**Usage limits are one table,** one line per account: no chart, no pace, no pooled total. Usage → Limits
and the small limits window show the same `LimitsTable`; upstream's pooled bars in
`UsageLimitsPooled.tsx` stay out. New things upstream adds to those bars go into the table or are left
out. E-mail addresses are never blurred there, nor in the card over the usage icon. The Usage page has no button for the window. Expect passing tests and five lines: two uses of the
table, the button in the card over the usage icon, the palette and the shortcut:

```bash
vp test run apps/web/src/limitsWindow/limitGroups.test.ts
git grep -nE '<LimitsTable$|<LimitsTable |<LimitsWindowButton|action:limits-window|"usage.openLimitsWindow": \(' -- apps/web/src
```

**The user can name every account,** also one that only a usage hub reports: **Rename…** on its line, or
the pencil beside it. The name replaces the e-mail address in the table, the card over the usage icon and
the chat's limits; the address stays in the hint. It is one `everywhere` entry per account
(`packages/shared/src/accountNames.ts`, also read by the extension), found by the account's identity,
never by its place in a list. An account signed in on a machine is renamed there. Expect passing tests:

```bash
vp test run packages/shared/src/accountNames.test.ts
```

**Messages name a setting, not its place:** upstream's texts say "Settings → Labs", which is wrong here
and breaks when a place moves. Write "Turn on Thread groups in Settings". Settings search also finds
the names of the old pages. Expect four lines, from `mcpApps.ts` (another product),
`sidebarRowLayout.ts` (a tool description; changing it needs an eval run) and the two that tell an agent
where a gate script is set:

```bash
git grep -nE '(Settings|Labs) *(→|->|>) *[A-Z]' -- apps/{server,web,desktop}/src 'packages/*/src/**' |
  grep -vE '\.test\.|(System|Xcode) Settings|:[0-9]+: *(//|/?\*)|index\.css'
```

**Stable releases only:** no nightly choice in a settings page or menu. Expect `= false` once, the
two places that read it, and two `value="nightly"` options, both in `SettingsPanels.tsx` behind it:

```bash
git grep -nE 'OFFERS_UPDATE_TRACK( =|:| \?| &&)|value="nightly"' -- apps/web/src
```

A stable desktop build takes a saved nightly track as unset and refuses to switch to one, also when
another machine asks. The release workflow starts nothing here on a schedule and no nightly by hand.
Expect one line and passing tests:

```bash
git grep -nF "'busFred/myt3code' && github.event_name != 'schedule' && inputs.channel != 'nightly'" -- .github/workflows/release.yml
vp test run apps/desktop/src/settings/DesktopAppSettings.test.ts -t 'saved nightly track as unset'
vp test run apps/desktop/src/updates/DesktopRemoteUpdates.test.ts -t 'keeps a stable build on stable'
```

**Versions:** `-rev.N` publishes as stable, and no fork version is above upstream's latest stable
release. The version rules of the release live in `.github/scripts/release-version.cjs`. Expect one regex
line, passing tests, and a fork version whose `X.Y.Z` is not above upstream's:

```bash
grep -nF '(-rev\.\d+)?$' .github/scripts/release-version.cjs
node --test .github/scripts/release-version.test.cjs
vp test run packages/shared/src/semver.test.ts packages/shared/src/cliRelease.test.ts
gh release view -R busFred/myt3code --json tagName -q .tagName
gh release view -R pingdotgg/t3code --json tagName -q .tagName
```

**No macOS builds, AppImage-only Linux, telemetry off by default.** Upstream has the levels Off,
Minimal and Full and starts at Minimal; here nothing is sent until the owner picks a level. Expect two
macOS jobs that need `pingdotgg/t3code`, one `--skip-mac`, two `target: AppImage`, two
`target: [target]`, one `"off"`, no `.deb` upload and passing tests:

```bash
grep -nE -A3 '^  desktop_mac_' .github/workflows/release.yml | grep -oE "[a-z_0-9]+:$|repository == '[^']+'"
grep -nE -o -e '--skip-mac|target: AppImage' .github/workflows/release.yml
grep -nF 'target: [target],' scripts/build-desktop-artifact.ts
grep -n 'export const DEFAULT_TELEMETRY_TIER' packages/contracts/src/settings.ts
grep -nE '\*\.deb' .github/workflows/release.yml .github/workflows/release-desktop.yml
vp test run apps/server/src/telemetry/AnalyticsService.test.ts
```

**Links, downloads, updates and issue reports go to the fork.** Expect the fork in
the download page, the release page, the boot error page (download only: no report link, as the fork has no GitHub issues) and `cliRelease.ts`.
Upstream may remain only as the accepted old update feed, the "upstream released" notice and one
link to user docs. The triage agent (`apps/server/src/triage`) still works against upstream.

```bash
git grep -nE 'busFred/myt3code' -- apps/web/src packages/shared/src ':!*.test.*'
git grep -nE 'pingdotgg/t3code|t3\.codes/download' -- apps/web/src apps/desktop/src packages/shared/src ':!*.test.*'
```

**VS Code-like layout:** pin, snooze and settle only in the right-click menu of session rows; status
only as a dot at the end of the row, right before the time; the arrow of a session's items on the left, before the title, as a strip over the whole height of the entry that never opens the session or starts a drag; the same step to the right for every level, project, session, heading and row, with each line under its arrow (numbers in `sessionRowStart.ts`); no agent icon and no machine names in the list; tools as tabs, not a side panel;
separate windows with tabs; message columns; a tight chat header with the folder beside its branch and one ⋯
button (no VS Code button); one shared menu for rows, tabs, ⋯ and side chats; Cite and Ask in side chat
only in the right-click menu, never a floating bar. Expect `!props.sessionRow &&` under both constants, a
`null` for session rows, passing tests, and the look confirmed in step 6:

```bash
F=apps/web/src/components/sidebar/SidebarThreadRow.tsx
grep -nE -A1 'const (showPin|hoverControlRenders) =$' $F
grep -nE 'props.sessionRow \? null : (outline|hostPressureIcon)|dot=\{' $F
vp test run apps/web/src/chatPaneLayout.logic.test.ts apps/web/src/toolTabBridge.test.ts apps/web/src/components/chat/canvasStore.test.ts
vp test run apps/web/src/components/ChatView.browser.test.tsx -t 'opens tools as tabs beside the chat|gives a window its own tabs'
```

**Tabs are in the title bar in the VS Code-like layout,** in one row of 40 px over the whole window, with
the session list below it: the sidebar button, tabs, "+", and at the right the group's menu, search and the
bottom panel. No name in the middle, no "New session", "New project" or clock there. Groups side by side each
have their tabs over themselves; a lower group keeps its row. Some of the bar always stays free to drag the
window by, and the session list never moves a tab. Expect one line and a passing test:

```bash
git grep -n 'createPortal(tabBar, titleBar)' -- apps/web/src/components/ChatPaneHost.tsx
vp test run apps/web/src/components/ChatView.browser.test.tsx -t 'opens tools as tabs beside the chat'
```

**Tabs in the VS Code-like layout** take their colors from the imported VS Code theme, also in what the
theme leaves to VS Code. The tab of a chat that waits for the owner has the color and edge of its row in
the list, by the same rule, in every window; one scrolled out of sight leaves a mark at the strip's end.
Expect passing tests and two lines:

```bash
vp test run packages/shared/src/vscodeThemeImport.test.ts apps/web/src/components/sidebar/needsYou.logic.test.ts
git grep -n 'needsYouSurfaceClassName(needsYou' -- apps/web/src/components/ChatPaneHost.tsx
```

**No rounded corners in the VS Code-like layout,** in any window, menu or dialog. Only circles by meaning
stay: status dots, switches and knobs, radio buttons, spinners, avatars, the send button. New upstream
code with a radius of its own needs `--roundness` (docs/internals/10). Expect `--roundness: 0` once, and no
fixed radius beside the slider's thumbs:

```bash
git grep -n -e '--roundness: 0;' -- apps/web/src/index.css
git grep -nE 'rounded(-[a-z]+)?-\[[0-9.]+(rem|px|%)\]' -- 'apps/web/src/**/*.tsx' ':!*.test.tsx'
```

**One list, in this order, without the headings "Needs you", "Pinned" and "Sessions":** sessions that
wait for the owner, unsent drafts, pinned sessions, the section **Workspaces**, then one row with the
tabs **Projects** and **Tasks** and, beside them, the buttons of the open tab. Workspaces open and close
like a project, remembered per device; closed, the dot of the most urgent one stands beside the word. The
section is not there where there are no workspaces to offer (a workspace's own window, a browser). The
tab is remembered per device; opening a session from elsewhere goes back to Projects. The least width of
the list shows both tabs and both buttons whole. Each waiting session is moved to the top, also a pinned
one or one in a closed project: standing still in yellow, going on in blue, no state word, one flash
when it arrives. It keeps its place among the pins and returns to it. Expect a passing test, the rows
and the flash, the section and the heading, the dot, and nothing from the last line:

```bash
vp test run apps/web/src/components/sidebar/needsYou.logic.test.ts
grep -nE '\.\.\.needsYou\.map\(\(\{ key, thread, kind|flashNeedsYou\(' apps/web/src/components/Sidebar.tsx
grep -nE '<(SidebarProjectsHeading|WorkspaceSection)$' apps/web/src/components/Sidebar.tsx
grep -n '<WorkspacesDot />' apps/web/src/workspaces/WorkspaceList.tsx
grep -nE 'needs-you-header|"pinned-group"' apps/web/src/components/Sidebar.tsx
```

**The headings in the list are bands without gaps:** Workspaces, projects and thread groups go from edge
to edge, right under each other, with one line of 1 px between them and between a band and its rows, also
in workspace windows. "No project" is a band like the others, without a dashed frame. Inside a project
the lines between rows start at its vertical line, and in a thread group at the group's; the strip left of
it stays plain. The line after a project's last row goes the whole width. Expect one line each:

```bash
grep -n 'SIDEBAR_BAND_CLASS_NAME =' apps/web/src/components/sidebar/SidebarSectionLine.tsx
grep -n 'sessions ? SIDEBAR_BAND_CLASS_NAME' apps/web/src/components/sidebar/SidebarProjectFolderHeader.tsx
grep -n 'group.isScratch && !sessions' apps/web/src/components/sidebar/SidebarProjectFolderHeader.tsx
grep -n ': inProjectFolder && !props.lastInProject' apps/web/src/components/sidebar/SidebarThreadRow.tsx
```

**Pinned and waiting sessions** show the title over the full width, up to two lines, and below it one
line with the project's icon and name, the dot and the time. Arrow or state icon and title stand in the
columns of a project's row. No grip: the row itself is dragged, on touch after a hold. Over the list a
line shows its new place, and near the upper or lower edge the list scrolls; outside the list the same drag opens it in a group or window. Alt+Up/Down on
the row and **Move up** / **Move down** in its menu do the same. Expect the line, both uses of the drag,
the keys and the two menu entries:

```bash
grep -n 'const projectLine = rootRow' apps/web/src/components/sidebar/SidebarThreadRow.tsx
grep -nE 'showPinnedRowDrag\(|moveThreadContextDragGhost\($' apps/web/src/components/Sidebar.tsx
grep -n 'Alt+ArrowUp Alt+ArrowDown' apps/web/src/components/sidebar/SidebarThreadRow.tsx
grep -nE '"pin-(up|down)" as const' apps/web/src/components/threadActionMenu.logic.ts
```

**Scheduled tasks are a tab beside Projects,** in the VS Code-like layout and in workspace windows, which
list only their own projects' tasks. All connected machines, next run first, paused last; the machine's
name only with several. A click opens the form of the settings page, never a second one, and that page
stays. Filter and Add project show only on Projects. The open form outlives a lost connection
and a changed tab, and saving it takes back nothing another device changed meanwhile. Nothing polls. "Open last session" needs the fork's
own column `last_thread_id`. Expect passing tests, one line for the form and four for the column:

```bash
vp test run apps/web/src/components/sidebar/scheduledTasks.logic.test.ts
vp test run apps/server/src/scheduledTasks/ScheduledTaskService.test.ts -t 'fresh-session task launches'
grep -n 'module.ScheduledTaskEditorDialog' apps/web/src/components/sidebar/SidebarTaskList.tsx
grep -n 'last_thread_id = COALESCE\|AS last_thread_id\|last_thread_id TEXT' apps/server/src/scheduledTasks/ScheduledTaskService.ts apps/server/src/persistence/Migrations/ForkAuthLifetimes.ts
```

**Titles get the room in the session list:** no agent icon in any row (hover card and screen readers
name it), a time that takes room from the title's first line only, an icon with a hint instead of a
state word, and a line from each section's arrow to its last row. Expect no line from the first command and three `RowState` icons from the second:

```bash
git grep -nE 'SidebarAgentIcon' -- apps/web/src
grep -nE 'icon=\{(tab.agent|server.terminal === null|PauseIcon)' apps/web/src/components/sidebar/SidebarSessionChildren.tsx
```

**Closing the main window** has one row, "Closing the main window": Keep running, Quit, agents keep
working, Quit everything, or Ask, which is the default and shows our dialog. "Keep running" is
upstream's `keepRunningInTray`, and the tray is upstream's too; there is no second switch for it. A
choice saved by a version before 0.1.18 moves over by itself. Expect one line and passing tests:

```bash
grep -n '"keep-running-in-tray"' apps/web/src/settingsWindow/droppedSettings.ts
vp test run apps/desktop/src/window/DesktopTray.test.ts apps/desktop/src/backend/DesktopServiceDecision.test.ts apps/desktop/src/settings/DesktopAppSettings.test.ts
```

**After a restart** every separate window is back, and the tab used last is in front, not a new
thread. Expect `!== false` in the first line and two lines from the second:

```bash
grep -n 'isQuitting: ' apps/desktop/src/preload.ts
grep -n 'resumeSavedTab' apps/web/src/routes/_chat.index.tsx
```

**Side chats** (settle, turn into a session), **sections by label, question cards that don't block,
"send later", Choose… for updates.** Expect passing tests, none skipped by a changed name:

```bash
vp test run apps/web/src/components/sidebar/threadSections.logic.test.ts apps/web/src/components/sidebar/sidebarSessionChildren.logic.test.ts
vp test run apps/server/stories/ThreadFork.story.ts -t 'settles idle side chats|turns a side chat into a listed fork'
vp test run apps/server/stories/QueueAndHolds.story.ts -t 'Messages held for later|does not wait on'
vp test run apps/web/src/components/chat/ComposerPendingUserInputPanel.navigation.browser.test.tsx -t 'set aside'
vp test run apps/web/src/components/sidebar/SidebarUpdatePill.browser.test.tsx -t 'after Choose'
```

**Fewer wake-ups:** an idle thread gets its subagents' results, and other agents' ordinary messages,
together in one turn, after 5 minutes at the latest. Only `urgent` starts it at once. Nothing held may
get lost: not at a restart, a settle, a usage limit or behind a person's paused queue. Expect two
defaults of `succeed(5)`, one of `succeed(true)`, and passing tests:

```bash
grep -A2 -E '^  (subagentResultHoldMinutes|laterMessageHoldMinutes|holdAgentMessages): [A-Z]' packages/contracts/src/settings.ts | grep -o 'succeed([a-z0-9]*)'
vp test run apps/server/stories/HeldResults.story.ts apps/server/stories/JoinedWakes.story.ts
```

**No question without a card:** an agent whose reply asks the user something, with no card for it, is
sent back once, in the write that ends the turn, so the thread is never announced as finished twice.
Never for subagents, and never twice for one turn. Expect one `succeed(true)` and passing tests:

```bash
grep 'remindUnaskedQuestions: Schema.Boolean' packages/contracts/src/settings.ts | grep -o 'succeed(true)'
vp test run apps/server/stories/QuestionReminders.story.ts packages/shared/src/unaskedQuestion.test.ts
```

**A question card carries its own context,** so it makes sense the next morning without the chat: a
part above the question that scrolls by itself, a large view with the same half-typed answer, and
the answers to what the user asked meanwhile. Expect passing tests and one line for the text agents
read:

```bash
vp test run apps/server/stories/QueueAndHolds.story.ts -t 'keeps its context|waits on shows'
vp test run apps/server/src/mcp/toolkits/core.test.ts -t "stores a card's context"
grep -n 'opens it the next morning and remembers nothing' apps/server/src/mcp/toolkits/message/tools.ts
```

**A question is never closed by accident.** No X on a question card: the arrow hides it, and a red
**Dismiss** stands apart and asks first. Esc never dismisses. A question that closed without an answer
keeps a row in the chat with **Answer after all**, which opens it again with what was typed; one the
agent stood still for is then answered by a message. Phones read a reopened question like a new one: it
is a new request, whose id starts with the first one's, so a late answer to the closed one is refused.
A typed answer is never lost: with its files it stays with its question over a restart, a dismissal, Stop
and a failed session, and goes to the message box under its question when another device answered first.
A file leaves its question only when the server took that very answer or names the file's upload
(`answerUploadIds`), or once it is in the message box. The phone apps key drafts by the exact request.
Expect passing tests, two uses of the button and the capability in the server:

```bash
vp test run apps/server/src/orchestration-v2/runtimeLayer.test.ts -t 'dismisses a message-capable question'
vp test run apps/web/src/components/chat/ComposerPendingUserInputPanel.navigation.browser.test.tsx -t 'opened again'
vp test run apps/web/src/questionAttachments.test.ts apps/web/src/questionAnswers.test.ts
git grep -n '<DismissQuestionButton' -- apps/web/src/components/chat
grep -n 'questionReopen: true' apps/server/src/environment/ServerEnvironment.ts
```

**A question card in a narrow group** keeps its heading on one line, cut with "…", its buttons beside it
as icons (the red Dismiss too), is as wide as the message box and has no box inside the box. Expect one
line:

```bash
grep -n '<Trash2Icon' apps/web/src/components/chat/DismissQuestionButton.tsx
```

**An answer can hold whatever a message can,** also in the large view of a question: that view shows
the message box itself, moved there, never a plain text field of its own. Nobody has to leave that view
for a screenshot or a quote: a paste or drop anywhere in it goes into the answer, and text on the card
has the chat's right-click **Cite**. Pictures and quotes reach the agent, also for a question it waits
on. Expect passing tests and three lines:

```bash
vp test run apps/server/src/orchestration-v2/Orchestrator.control-reads.test.ts apps/server/src/orchestration-v2/ThreadMessageIntake.test.ts
grep -n 'onPasteOutside(event.clipboardData' apps/web/src/components/chat/QuestionCardDialog.tsx
grep -n 'createPortal(composerSurface, answerSlot)' apps/web/src/components/chat/ChatComposer.tsx
grep -n 'ref={onAnswerSlot}' apps/web/src/components/chat/QuestionCardDialog.tsx
```

**Each question of a card shows its own page.** `ask_user` refuses a card with several questions whose
shared `context` is long or has pictures while no question has a part of its own. The large view names
the questions as tabs, starts each page at the top, folds the shared part from the second question on
and comes back to where each page was left. Expect passing tests and three lines:

```bash
vp test run apps/server/src/mcp/toolkits/core.test.ts -t "stores a card's context"
git grep -n 'What all questions are about\|<QuestionContextScroll$' -- apps/web/src/components/chat
```

**A floating list uses the height there is.** The palette starts near the top and grows downwards to the
window's height less 5 % at each end; lists that hang on a button take the room beside it. A short list
stays short, and the search field stays where it is while typing. No fixed cap on a list of its own.
Capped on purpose: the composer's `@` and `/` menu, which would cover the chat, the model picker over
the message box (half the window), and lists inside a page or a form. Expect no line:

```bash
git grep -nE '(ComboboxList|AutocompleteList|CommandList|MenuPopup|SelectContent)[^>]*max-h-[0-9]|23rem|max-h-105' -- apps/web/src/components apps/web/src/workspaces ':!*ComposerCommandMenu.tsx'
```

**Dragging a tab, or a session from the list,** shows a "New window" spot at the bottom center, also in
a maximized window. It wins over splitting the group below. Both can go to any window. Expect five
lines or more, then two uses of the shared `tabDrag` for sessions:

```bash
grep -n 'isOverNewWindowSpot\|newWindowSpot' apps/web/src/components/chat/threadContextDrag.ts
grep -c 'tabDrag(view' apps/web/src/components/chat/threadContextDrag.ts
```

**A right-click opens a menu only where there is something for it.** In the app's own windows: a text
field (spelling, Cut, Copy, Paste, Select All), selected text (Copy), a link, an e-mail address or a
picture. Pages in the built-in browser keep the full menu. Ctrl/Cmd+A outside a field, terminal or file
never selects the text of the whole window. Expect passing tests and one line:

```bash
vp test run apps/desktop/src/window/DesktopWindow.test.ts -t 'only where there is something for it'
grep -n 'keepSelectAllInFields();' apps/web/src/appInit.tsx
```

**No tab disappears:** when a split half has no room, its tabs stay in the strip of the shown half.
**Lists, tabs and headers never select text**, and full screen leaves no room for window buttons.
Expect two uses, one rule and two lines:

```bash
grep -c '<OtherPaneTabs' apps/web/src/components/ChatPaneHost.tsx
grep -A5 '^\[data-app-sidebar\],' apps/web/src/index.css | grep -c 'user-select: none'
grep -c 'data-window-fullscreen' apps/web/src/index.css
```

**Queued messages** always show Send now, Edit and Remove as icons, also in the folded card: nothing
appears or moves on hover, and shortcuts are only in the hints. Expect `0`:

```bash
grep -cE 'group-hover/queued|<Kbd' apps/web/src/components/chat/QueuedRunsControl.tsx
```

**`t3 update` asks one question** for the service and the desktop app together. Expect one line:

```bash
grep -n 'Restart the service and update the desktop app' apps/server/src/cli/update.ts
```

**The update window updates the desktop apps of other machines too**, not only their servers, and
never by force: no dialog, no password, no killed or started app there, and typed text survives.
Expect passing tests, one line that asks each updated server for its app, and one that saves first:

```bash
vp test run apps/server/src/desktopUpdate apps/desktop/src/updates/DesktopServiceAppUpdate.test.ts apps/web/src/saveWork
vp test run apps/web/src/components/sidebar/updateEverything.logic.test.ts -t 'desktop apps of other machines'
grep -n 'await updateApp(app, true)' apps/web/src/components/sidebar/useUpdateEverything.ts
grep -n 'yield\* saveWork.saveAll' apps/desktop/src/updates/unattendedInstall.ts
```

**Project colors:** no two projects share a color until all 17 are used, and only the icon shows it
unless the user picks the rows too. Without that, project rows have a plain gray band, because colored
neighbors clash. Expect passing tests, `"icon" as const` as the default and one line for the band:

```bash
grep -n 'sessions && SIDEBAR_BAND_TINT_CLASS_NAME' apps/web/src/components/sidebar/SidebarProjectFolderHeader.tsx
grep -A2 'projectColorMode:' packages/contracts/src/settings.ts
vp test run apps/web/src/projectIdentity.test.ts
```

**Message columns** stay when a chat gets narrow, and the columns button changes only its own tab.
A column has at least 40 characters (`LOWEST_CHAT_MIN_LINE_WIDTH`): below that a chat shows one column
fewer at a time, and they come back by themselves. The number the owner asked for is never overwritten.
Expect `"keep"` and `"tab"` as the defaults, and passing tests:

```bash
grep -A2 -E 'chatColumns(WhenNarrow|ButtonScope): ' packages/contracts/src/settings.ts
vp test run apps/web/src/components/chat/canvasStore.test.ts
```

**Nothing that can't be read in two parts is split between two columns:** pictures, pages, diagrams,
videos and apps stand whole in the column with their larger part, at most about half a column high. The
other column shows a line that brings them back, never an empty box or a gap above a quarter column. A
page goes on running as it changes the column. No line of text is lost or repeated. Scrolling up stops
with the first message at the top of the first column, and older messages load before a column is empty.
Expect passing tests:

```bash
vp test run apps/web/src/components/chat/timelineColumnLayout.test.ts
vp test run apps/web/src/components/chat/MessagesTimeline.browser.test.tsx -t 'keeps a page whole'
```

**A picture or diagram shows larger while the pointer rests on it** (0.7 s): in the chat, question cards,
queued messages and the message box, only if it is shown smaller or cut. It never grows above its real
size, fades or moves the chat, and nothing opens on touch or over a page, whose button to open it large
is always visible. Expect every file that shows such a picture:

```bash
git grep -lE 'hoverPreviewProps|setHoverPreviewSource' -- apps/web/src/components/chat
```

**The message box stays in order in a narrow group,** measured by its own width, not the window's.
When there is no room, names go first and icons stay, then the context figure goes, then the rest moves
to a second line. Attach, the microphone and Send, Submit or Stop are always there, and nothing overlaps.
Expect one line each:

```bash
grep -n '<div className={COMPOSER_TOOLS_CLASS}>' apps/web/src/components/chat/ChatComposer.tsx
grep -n 'data-context-figure' apps/web/src/components/chat/ThreadDetailsUsage.tsx
grep -n 'layout === "wrap-narrow"' apps/web/src/components/chat/ComposerBanner.tsx
```

**Agent updates** show on the update button, never as a bar over it. Expect no file from the first
line, and passing tests:

```bash
git ls-files 'apps/web/src/components/sidebar/SidebarProviderUpdatePill*'
vp test run apps/web/src/components/ProviderUpdateLaunchNotification.logic.test.ts
```

**Notifications:** "needs you" and "finishes" each have their own alert, sound and volume. The bus bell
rings for "needs you" unless the user chose otherwise. Expect both sounds and passing tests:

```bash
git ls-files 'apps/web/src/assets/notification-*.mp3' | grep -cE 'bus-bell|meow'
vp test run apps/web/src/notificationSettings.test.ts apps/web/src/lib/soundLevels.test.ts
```

**Shortcuts start from VS Code's keys**, and the user's own changes stay over any preset. New upstream
defaults arrive by themselves; check that none takes a key of `VSCODE_KEYBINDINGS`. Expect `"vscode"`,
one use of `layerWithPresets` in `server.ts`, and passing tests:

```bash
grep -A2 'keybindingPreset: KeybindingPreset' packages/contracts/src/settings.ts
grep -n 'Keybindings.layerWithPresets' apps/server/src/server.ts
vp test run packages/shared/src/keybindingPresets.test.ts apps/server/src/keybindings.test.ts
```

**Workspace windows:** a session can be open in the main window and in each workspace at once. In the
VS Code-like layout the taskbar says `T3 Code` in the main window, also without any workspace, and
`<name> – T3 Code` in a workspace, whose name also stands before its tabs. New code
that asks for "the window of this thread" must say from which window. Expect passing tests, and only
`chatPaneActions.ts` and `toolTabBridge.ts` for the second line:

```bash
vp test run apps/web/src/chatPaneLayout.logic.test.ts apps/web/src/toolTabBridge.test.ts
git grep -l 'findPaneTabWindow(' -- apps/web/src ':!*.test.*' ':!*.logic.ts'
vp test run apps/web/src/components/ChatView.browser.test.tsx -t 'in the main window and in a workspace'
```

**Workspaces are only a view:** they own no threads and never copy one, and new threads of their
projects show up by themselves. The main window keeps listing everything. Hiding a thread in a
workspace does not settle or archive it. A project or session whose machine is away stays, in gray,
and saving the dialog never removes it.

**What a window asks for happens in that window:** a click on a tab, a row, a link, a helper, a task's last
session, a new chat, a dropped file or a dialog there never brings the main window forward or changes its
tab, also when both show the same chat. Only what belongs to the main window (Settings, Usage, pull
requests, issues, browser tabs) goes there. Expect a passing test and nothing from the second line:

```bash
vp test run apps/web/src/components/ChatView.browser.test.tsx -t 'one thread in the main window and in a workspace'
grep -n 'windowId = MAIN_PANE_WINDOW' apps/web/src/chatPaneActions.ts | grep -v 'function currentChatPaneLayout\|function chatPaneGridSize'
```

**A project is picked once for all machines; any session can be added to a workspace.** The dialog has
one row per project and no machine names, except for a project on a machine that is not connected.
Ticking it covers all its copies, also one whose folder is gone and ones added later. Two different
repositories of one name stay apart, told by their owner; where a name could mean two projects,
nothing is guessed. The session list, its shelves and its filter group by the same rule, so a project
has one row there too; "Keep separate" and a copy shown as its own project still stand alone. A copy
that joined without a repository never gives the row its name or icon, and no new thread starts in it
while another copy works; its pin counts, as unpinning reaches every copy. Single sessions, with or without a
project, are added in the dialog or with **Add to workspace** in the menu of one or several sessions.
Expect passing tests:

```bash
vp test run packages/client-runtime/src/state/projectGrouping.test.ts -t 'copy without a repository'
vp test run apps/web/src/workspaces/members.test.ts apps/web/src/workspaces/projectRows.test.ts apps/web/src/workspaces/threadMenu.logic.test.ts
```

**Where a person picks a project, it is one row for all machines,** and the machine is asked for next:
"New thread in…", the palette's search, the project button of a new chat, and the project filters of
issues and pull requests. No path and no machine name in the first list; two repositories of one name
show their owner. In the second step the machine at hand is first and highlighted, one that is off is
gray, and the picked machine is kept, whatever load balancing says. Places that are about one machine,
such as a scheduled task's project or "Move to project", list that machine's projects. Expect passing
tests and four lines:

```bash
vp test run apps/web/src/workspaces/projectRows.test.ts
git grep -nE '(onePerProject|filterChoices)\(' -- apps/web/src/components
```

**"No project" belongs to a workspace only when ticked.** The last row of the dialog's project list, off
by default: ticked, every session without a project belongs to it, on every machine and also later ones.
Not ticked, its band shows only while it holds a session or a draft, never as an empty 0; a session
started there without a project still joins. It is saved as a project entry, which rev.7 keeps. Expect
passing tests and one line:

```bash
vp test run apps/web/src/workspaces/members.test.ts -t 'without a project'
grep -n 'key: "no-project//all"' apps/web/src/workspaces/members.ts
```

**Workspaces are the same on all the owner's computers**, and the newest change of each name, project
or thread wins, so two edits at once both stay. Open tabs and window positions stay per computer.
Agents are not restricted by a workspace. Expect passing tests, and nothing from the other two lines:

```bash
vp test run packages/shared/src/workspaces.test.ts
git grep -nE 'closedWorkspaces|workspaceWindow' -- packages/contracts/src packages/shared/src
git grep -nE 'orkspaceEntry|@t3tools/shared/workspaces' -- apps/server/src
```

**`@` in a workspace offers to add a project that is only on another machine:** it never copies a file
at sending or lets an agent read the other machine, and the main window's `@` menu has no such rows.
The path goes only where the `@` text still stands, never into another draft, and no chat opens.
Expect passing tests:

```bash
vp test run apps/web/src/workspaces/mentionPlace.test.ts apps/web/src/workspaces/projectsElsewhere.logic.test.ts
```

When the owner decides something new like this, add it here in the same commit.
