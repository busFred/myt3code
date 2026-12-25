# Server updates

## Launcher ownership and compatibility

A [stable launcher](../../apps/server/src/serviceLauncher.ts) owns the runtime selected by systemd,
launchd, or Task Scheduler and is the only runtime writer of durable service state. Server children
request updates over inherited IPC and never rewrite their service definition. Foreground CLI
processes do not self-update.

Remote updates replace only the server child, not the launcher, so every existing background service
lags behind after a launcher-protocol bump. Keep new server runtimes compatible with the previous
launcher protocol unless impossible, and validate protocol compatibility during preflight.

Older launchers give a trial a fixed deadline, and a fix to it never reaches a service that already
runs one. So a launcher that waits for migrations says so in its context, and without that the
staged target's preflight refuses a remote update that is likely to outlast the deadline and points
at `t3 update --yes`. Do not infer this from the protocol, which did not change, or from the
installed unit: a committed update repoints the unit while the old launcher keeps running. The first
nightlies that wait do not say so and are treated like older launchers. That refuses only a retry
after a timeout, since they have already run the migrations that are too slow. A local
`t3 update` passes the same arguments, but must never be refused this way: it has no deadline and is
the way out. Only the server's own request runs the preflight with the launcher's context and no
agent thread id. A local update clears the context, but older CLIs pass on what their shell
inherited. T3 terminals and most agents set the thread id, which covers those; an agent shell that
does not can still be refused, so the message says to use a terminal outside T3 Code.

Installations use exact versions and stage/preflight before publishing an immutable runtime so
restarts never depend on npm cache eviction or a moving tag. On Windows the task retains the
versioned launcher so it can replace the listening child during remote updates. Before each child
starts, including trials and rollbacks, the launcher verifies or refreshes a copy of the selected
runtime at `runtime/current` so Windows Firewall sees a stable executable path.

If a leftover program keeps `runtime/current` locked, that start serves from
`runtime/versions/<version>`. A possible firewall question beats a service that cannot start. The
next start tries `runtime/current` again.

## Stopping the Windows service

Ending the service ends every agent it started, and with them an update an agent runs. Whatever
stops the service may therefore die at that moment, and must have arranged the return beforehand:

- Only a stop the user asked for disables the scheduled task. A disabled task starts nothing, so an
  updater that disabled it and then died left the service down for good.
- An update writes the new selection, registers the task enabled, and only then ends the old
  launcher. The task's one-minute trigger covers a start that never came.
- Work that needs the service down (replacing an installed runtime, database repair) moves the
  trigger's start two minutes ahead and holds the launcher's lock. If that process dies, the
  trigger fires and the launcher registers the normal task again. From inside the service this work
  is refused.
- Publishing a new version replaces nothing, so it must not stop the service.
- From inside, the new version is selected before the desktop app's installer runs and the service
  restarts after it. The installer reopens the app, which must find the restart pending: it then
  waits up to two minutes instead of offering the same update.

## The desktop app beside a service

The update window brings the desktop app on another machine along
([MachineAppUpdate](../../apps/server/src/desktopUpdate/MachineAppUpdate.ts)). The new server does it,
after its own update, so a fix to this path applies at once.

- **Always the server's own version.** The request names none, so a client can never pick an older
  release. Both calls need the same right as a server update, and no agent tool offers them.
- **An open app updates itself.** The server asks over the control socket `t3 app` uses
  ([DesktopServiceAppUpdate](../../apps/desktop/src/updates/DesktopServiceAppUpdate.ts)). The app
  trusts nothing it is told: release, track and direction come from its own feed. It refuses rather
  than opens a dialog, since nobody may sit there. An app from before 0.1.17-rev.7 answers
  "invalid request", which is how the server tells "open" from "closed".
- **Quitting destroys windows without `beforeunload`.** Before this restart every window saves and
  answers ([DesktopSaveWork](../../apps/desktop/src/window/DesktopSaveWork.ts)); one that stays silent
  stops the update. [saveWork](../../apps/web/src/saveWork.ts) needs no list of forms: a text field
  whose text the user changed counts as unsaved until it is empty, back to its first text, or gone.
  A field that says nothing else can refuse for as long as it is open, so it says:
  - `data-passing-text`: a search, a filter or an address, never worth keeping.
  - `data-saves-when-left`: saves on blur or Enter. `DraftInput` has it. On a screen with a button
    that saves, put `data-saves-by-button` around the fields, which switches it off.
  - `data-text-saved`: `true` while the shown text is the saved one.
- **Text that no field shows is lost silently.** A store or component that keeps typed text only in
  memory registers it with `addUnsentText` or `useUnsentText`; dictation calls `noteTypedText`. Rich
  editors are not watched: they save on `beforeunload`, register with `addWorkSaver` or call
  `setUnsavedEdits`.
- **A server in WSL ends with the app**, and so does the app's own server when it uses no service.
  The app refuses while one works on a thread or cannot be asked. One that never starts would refuse
  every time, so the app says so up front and counts as updated by hand.
- **electron-updater deletes the AppImage before the new one is in place**, so the app first checks
  that the disk has room for both.
- **The Windows installer closes every process in the app's folder.** So a Windows app is installed
  over only when it is surely closed: no socket, and no process from its executable. If Windows does
  not say, the app counts as open. An AppImage's file can be replaced while it runs.
- **Never ask for a password.** A Debian package is left to `t3 update` on that machine.
- **"Done" is what was read back**: the new version answering on the socket, or the installed file
  matching the release. An app that can only be updated by hand is named in the window, but must not
  keep the update button on.

## Version order

This fork publishes `X.Y.Z-rev.N` builds after upstream's `X.Y.Z`, so plain semver ranks them
backwards. Every decision about T3 Code versions (update, newer, downgrade, which runtime is newest)
uses [`compareT3Versions`](../../packages/shared/src/semver.ts), including the desktop app's own
updater, whose semver check [ElectronUpdater.ts](../../apps/desktop/src/electron/ElectronUpdater.ts)
overrides. Provider CLI versions keep `compareSemverVersions`.

## Commit boundary and database rollback

1. Record the pending update durably (atomic rename + fsync) before stopping the old child.
2. Refuse the update if a database snapshot will not fit on disk. The launcher copies the main file
   under a WAL read transaction while the server runs, reflinking it on Linux when the filesystem
   can. A reflink costs time per extent, so cloning a fragmented database can take as long as
   copying it; neither should count as downtime. The space check only covers a clone, so a failed
   reflink falls back to the offline copy instead of a full copy beside the live server. Before
   the clone, the launcher retries a best-effort checkpoint up to the snapshot. This makes it
   unlikely that a later checkpoint writes the main file mid-clone, which on XFS stalls every
   reader behind the clone. A long-running older reader can still prevent it, and the clone goes
   ahead anyway because correctness comes from the WAL. The offline backup clones after the stop
   where a clone can't run beside the server: macOS `cp -c`, XFS before Linux 6.7 and btrfs
   before 6.10, which block every read for the whole clone. The launcher copies the WAL after
   shutdown and checks that SQLite sees the same page count and latest event as the stopped
   database; a failed check falls back to an offline copy.
   Never overwrite a published snapshot on retry. Files outside SQLite (such as attachments) are
   outside rollback.
3. Start the new runtime as a trial. It must finish migrations, acquire fallible dependencies, bind
   HTTP, and hold long-running roots at the activation gate before reporting `prepared`.
   Migrations scale with the database, so the trial reports `migrating` while they run and the
   launcher restarts its deadline on each report. Launchers that predate the report ignore it.
4. Only after the launcher commits the new version durably and replies `committed` may the child
   release activation gates and accept work. A failed or timed-out trial stops and restores the
   snapshot before booting the old version. Another process (a CLI command, a duplicate server, a
   `sqlite3` session) can have the database open, and copying over files it holds corrupts the
   restore. Copy in place under SQLite's exclusive lock. SQLite grants it only when no other
   connection holds state for the database, and a connection that opens or first reads later
   waits. That needs a copy into the same file: macOS `cp -c` replaces the file, so there a
   connection opened earlier keeps the old one. If a process keeps the database open, restore
   into a new file and rename it into place, so that process keeps the old files. Copy in place
   without the lock only when nothing shows another process: SQLite cannot lock the file at all
   (a full disk, not a database), or on Windows, where the lock is untested. A restore that runs
   out of space waits and retries inside the launcher: exiting would use up the service manager's
   restart limit and leave the service down after space is freed. Keep that snapshot
   through service restarts in case the old version cannot open the restore. Mark it `.retained`
   only after recording the outcome.
   The next valid update request reclaims it even if a reinstall cleared the update record.

## Client acknowledgement

An accepted update RPC is only pending. Clients correlate the launcher's update ID with the
reconnected ready state to distinguish commit from rollback. Desktop updates use a two-phase handoff
(prepare token while connected, commit after receiving it) because installing stops the bundled
backend.

## Recovering interrupted threads

- On startup, retire effects tied to the lost process before admitting new work.
- Persist restart-continuation intent in the durable outbox and wait for activation before running
  it so slow providers never delay readiness or the launcher's commit boundary.
- Cap consecutive crash recoveries per unfinished turn so a crashing turn cannot loop forever.
- Never auto-continue a turn that is archived, settled, snoozed, user-stopped, or waiting on a
  blocking user action (approval, question, or secret).
