# Updating T3 Code

T3 Code clients and servers can run on different machines and must share a compatible orchestration protocol. When a server or provider is behind, the sidebar update button and **Settings → Updates** handle updates.

## Update everything at once

The desktop app and servers running as a T3 Code background service download updates for their current track in advance. Preparing an update leaves the app and server running. Choose when to install it, since restarting can interrupt work.

Click the **Update** button at the bottom of the sidebar (web or desktop) to update outdated providers, behind servers, and the desktop app in one step. While agents update, the button shows the progress; point at it, or tap it, to see each one. A failed update stays on the button until you dismiss it.

- Hover to preview what will update; click while running to view per-machine progress or retry failures.
- **Update** in the dialog updates everything listed. **Choose…** lets you pick instead: untick **T3 Code** to update only providers, untick a provider to leave it as it is, or untick a machine to skip it. The computer you are on can be left out too; the others still get the new version. Updating only providers restarts no server.
- A machine that runs the background service and has the desktop app updates both: **Server and app**, or **App** when only the app is behind. If the app is closed there, it is updated and stays closed. If it is open, it saves what you typed, restarts, and brings its windows back.
- Some apps need you at that machine; the window says which and why. A Debian package needs your password once (run `t3 update` there), and on macOS you install the new version yourself. An open Windows app older than 0.1.17-rev.7 needs a restart there.
- An app with unsaved settings or a half-written answer to a question does not restart. Finish that there, then choose **Retry**.
- Confirmation dialogs show which machines are skipped (offline or manual-only) and how many active threads will pause/resume.
- Choose **Later** on the desktop restart countdown to restart when ready.

## Continue threads after restarts

**Settings → Sessions → Limits and restarts → Continue after a restart** is enabled by default. After an update, crash, or reboot (once T3 Code starts again), supported active threads automatically resume—and threads waiting on subagents or monitors are woken and notified that background work stopped.

- Threads waiting for your approval/answer/secret—or archived, snoozed, or settled—are not auto-resumed.
- After 3 consecutive crash recoveries of an unfinished turn, the thread waits for your next message.
- Updating from V1? Read [Threads from older T3 Code versions](./thread-migration.md).

## Update a connected server manually

| Situation                           | Action                                                                                                |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Background service / desktop server | Open **Settings → Updates → Choose what to update** (desktop hosts relaunch automatically).           |
| Installed `t3` CLI                  | Run `t3 update <version>` on the host (then `t3 service restart` if you declined the restart prompt). |
| `npx` server                        | Stop the server and relaunch with `npx t3@<version>` and your usual flags.                            |
| Package manager (Nix, AUR)          | Update via your package manager.                                                                      |

Each server checks npm/Homebrew/pnpm using its own local registry and proxy settings.

## Update providers

Open an agent in **Settings → Agents → Accounts and models** and click **Update**, or update several at once with **Settings → Updates → Choose what to update**. Running chats keep using their current CLI until they end; new sessions and model catalogs refresh automatically. (**Look for agent updates** in **Settings → Updates** must be enabled to fetch model catalog updates.)

Turn on **Install them automatically** in **Settings → Updates** to install compatible updates when no agent is working or waiting for your approval. A new release is installed once it has been out for a day, and a failed update is retried once a day later (requires **Look for agent updates**).

## Mobile updates

- Update connected environments and providers from **Settings → Environments** on mobile.
- Update the mobile app via the App Store or Google Play (background over-the-air updates apply on next app switch and preserve drafts/queued messages).

## Troubleshooting

- **Version mismatch**: Update whichever side (app or server) the connection notice names.
- **Failed update**: Retry once; confirm you updated the host machine (not just the client) and that only one server owns the T3 home directory.
- **macOS Alpha → Beta**: Open `/Applications/T3 Code (Beta).app` manually and re-pin it to the Dock.
- **Desktop won't start?** If the recovery window reports an incompatible migration history, use the build that last wrote to the database or install a compatible update. Select **Update** if available or **Copy details** for a bug report.
