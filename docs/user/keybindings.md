# Keybindings

Customize keyboard shortcuts in **Settings → Keyboard → All shortcuts** on web and desktop. That list lists every available command ID and default binding.

To free a default shortcut, choose **Unassign** from its row menu (**Reset to default** restores it).

> Note: `mod` means `Cmd` on macOS and `Ctrl` on Windows and Linux.

## Start from VS Code or T3 Code

**Settings → Keyboard → Start from** picks the shortcuts you start from: **VS Code** (the default), **T3 Code**, or **My profile**, the set you kept with **Save as my profile**. Shortcuts you changed yourself stay as they are, whichever you pick.

The rest of this page lists T3 Code's own keys. VS Code's set differs in these:

| Action                  | VS Code set                                                                                      | T3 Code's key also works |
| ----------------------- | ------------------------------------------------------------------------------------------------ | ------------------------ |
| Command palette         | `mod+shift+p` or `F1`                                                                            | Yes, `mod+k`             |
| Pin a session           | Not set                                                                                          | No                       |
| Terminal                | `` Ctrl+` ``                                                                                     | Yes, `mod+j`             |
| New terminal, in one    | `` Ctrl+Shift+` ``                                                                               | Yes, `mod+n`             |
| Split the terminal      | `Ctrl+Shift+5`, on a Mac `Cmd+\`                                                                 | Yes, `mod+d`             |
| Open to the side        | `mod+\`                                                                                          | Yes, `mod+Alt+Shift+O`   |
| Changes                 | `Ctrl+Shift+G`                                                                                   | Yes, `mod+d`             |
| Pick Git branch         | Not set, on a Mac `Cmd+Shift+G`                                                                  | Only on a Mac            |
| Back and forward        | Windows `Alt+Left/Right`, Linux `Ctrl+Alt+-` and `Ctrl+Shift+-`, Mac `Ctrl+-` and `Ctrl+Shift+-` | Yes, `mod+[` and `mod+]` |
| Pick model              | `mod+Alt+.`                                                                                      | Yes, `mod+shift+m`       |
| Pick permissions        | `mod+.`                                                                                          | Yes, `mod+shift+a`       |
| Close a tab, on Windows | `Ctrl+F4`                                                                                        | Yes, `Ctrl+W`            |

In a browser, Firefox keeps `Ctrl+Shift+P` for a private window. Use `F1` or `mod+k` there.

## Common composer shortcuts

| Action                      | Default         | Notes                                                                                                                                                                    |
| --------------------------- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Start / finish dictation    | `mod+shift+d`   | `Esc` discards. See [Voice input](./voice-input.md).                                                                                                                     |
| Opposite queue/steer action | `mod+Enter`     | Uses the non-default follow-up behavior while a turn runs.                                                                                                               |
| Start thread in background  | `mod+Alt+Enter` | Also `mod+Enter` in a new thread outside the VS Code-like layout.                                                                                                        |
| Send and go to next thread  | `mod+Enter`     | In an idle thread outside the VS Code-like layout; stays for a draft begun during a turn, queued messages, or background work. Add `Shift` if sending needs `mod+Enter`. |
| Send first queued message   | `Ctrl+Enter`    | Empty or unfocused composer on Windows/Linux, or once stopped; `mod+Shift+Enter` also works while typing. Steers, or starts a turn.                                      |
| Pick model                  | `mod+shift+m`   | `mod+shift+up/down` switches providers inside the picker.                                                                                                                |
| Pick host / environment     | `mod+shift+h`   | Bind **Composer: Cycle Host** to step without a menu.                                                                                                                    |
| Pick effort                 | `mod+shift+e`   | Use `ctrl+shift+,` to decrease effort or `ctrl+shift+.` to increase it without opening the picker. Use Control on Mac too.                                               |
| Pick permissions            | `mod+shift+a`   |                                                                                                                                                                          |
| Pick workspace mode         | `mod+shift+x`   | `mod+shift+l` reuses the previous worktree directly.                                                                                                                     |
| Pick Git branch             | `mod+shift+g`   |                                                                                                                                                                          |

Configure whether `Enter` sends or requires `mod+Enter` in **Settings → Sessions → Sending messages → Send with** (`Shift+Enter` always inserts a newline).

In the model picker, use `Left`/`Shift+Tab` to move to the provider list, `Right` to return to search or move into effort levels, and `Up`/`Down`/`Enter` to select.

## Copy pull request and thread references

- `mod+shift+c`: Copies the open PR's URL (or copies a thread chip link when no PR is open).
- `mod+shift+k`: Copies the open PR's `#number`.

Remap under **Copy Link or Thread** and **Copy Number** in **Settings → Keyboard → All shortcuts**.

## Find

- **Current thread** (`chat.find`, default `mod+f` outside terminals/previews): Searches all messages and plans in the thread (requires an up-to-date server). Use `Enter` / `Shift+Enter` to step through matches and `Esc` to close.
- **Diffs** (`mod+f` inside a diff or PR Code tab): Searches all loaded files in the diff, unfolding matching files. Not configurable. Very large uncommitted diffs only search files loaded so far.
- **PDF** (`preview.find`, default `mod+f`): Search the loaded document with the PDF pane focused. Press Esc to close Find.
- **Browser page** (`preview.find`, default `mod+f` in a desktop browser tab): Searches the open page. If a page handles `mod+f` itself, use the browser's **⋮** menu. Not supported in web clients or streamed browser tabs.

## Chat panes

These commands are available in the [VS Code-like layout](./appearance.md#layout). Except where noted, they need the terminal to be out of focus.

In the VS Code-like layout, `mod+Enter` sends a message or quote in the current tab. Use `mod+Alt+Enter` to send and open a new draft.

Use `mod+1` through `mod+9` to select tabs in the focused group from left to right. An empty position does nothing. Use `Ctrl+Tab` or `Ctrl+Shift+Tab` to cycle through recently used tabs. Release Ctrl to switch. `Ctrl+Tab` also works from inside a terminal.

This layout has no right panel, so these shortcuts act on tabs and groups instead:

| Default       | Command                      | In this layout                                                                                                                   |
| ------------- | ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `mod+W`       | `rightPanel.close`           | Closes the focused group's current tab, or an empty group. Also from inside a terminal tab, which asks before the terminal ends. |
| `mod+T`       | `rightPanel.new`             | Opens the focused group's **+** menu.                                                                                            |
| `mod+Alt+B`   | `rightPanel.toggle`          | Switches between a chat and the tool you last used with it. Without one, opens the **+** menu.                                   |
| `mod+Alt+E`   | `rightPanel.toggleMaximized` | Maximizes or restores the focused group.                                                                                         |
| `mod+D`       | `diff.toggle`                | Opens the chat's diff, or closes it when it has the focus.                                                                       |
| `mod+Shift+J` | `preview.toggle`             | Opens the chat's browser tab, or puts it away when it has the focus. The page stays open.                                        |
| `mod+Shift+T` | `view.reopenClosed`          | Reopens the last closed tab, including chats, where it was.                                                                      |

With [several windows](./appearance.md#use-several-windows), these shortcuts act on the window that has the keyboard.

With the keyboard in the terminal drawer, `mod+W` closes that drawer's terminal, not the chat above it.

Browsers may reserve these keys. In Settings → Keyboard → All shortcuts, rebind `thread.jump.1` through `thread.jump.9` and `rightPanel.close` to use other keys.

| Action                         | Command                    | Default               |
| ------------------------------ | -------------------------- | --------------------- |
| Chat Pane: New Side Chat       | `chatPane.newSideChat`     | `mod+Alt+Shift+U`     |
| Chat Pane: Open to the Side    | `chatPane.openToSide`      | `mod+Alt+Shift+O`     |
| Chat Pane: Focus Next          | `chatPane.focusNext`       | `mod+Alt+Shift+Right` |
| Chat Pane: Focus Previous      | `chatPane.focusPrevious`   | `mod+Alt+Shift+Left`  |
| Chat Pane: Close               | `chatPane.close`           | `mod+Alt+Shift+W`     |
| Chat Pane: Maximize or Restore | `chatPane.toggleMaximized` | `mod+Alt+Shift+M`     |

## Hardware keyboards on iPad and Android

- **iPad**: `Cmd+1`–`Cmd+9` open the first nine visible threads. Hold `Cmd` to see each thread's number; the numbers stay put until you let go, even if new activity reorders the list. `Cmd+K` opens the command palette (prefix with `>` for actions only); `Cmd+Shift+H` cycles host on a new thread. `Return` sends (`Shift+Return` for newline; `Cmd+Return` for opposite follow-up). Change Return behavior in **Settings → Keyboard**.
- **Android**: `Ctrl+1`–`Ctrl+9` open threads the same way, and holding `Ctrl` shows their numbers. Same composer Return behavior using `Ctrl` instead of `Cmd`. The on-screen keyboard's Return always inserts a newline.

## Edit the configuration file

Keybindings are stored on the environment's machine at `~/.t3/userdata/keybindings.json` as a JSON array:

```json
[
  { "key": "mod+g", "command": "terminal.toggle" },
  { "key": "mod+shift+g", "command": "terminal.new", "when": "terminalFocus" }
]
```

A shortcut you change in Settings applies on all your machines with the same operating system. An edit of the file counts for that machine only. **Settings → Keyboard → Show all** lists what a machine has of its own; choose **Same as everywhere** to undo it.

New default bindings are added on startup without overwriting customized commands. Invalid rules are ignored; an unparseable file falls back to defaults.

### Rule shape and key syntax

Each rule requires `key` and `command`, plus an optional `when` condition. Project scripts use `script.{id}.run` (e.g. `script.test.run`).

Join modifiers and keys with `+` (`mod`, `cmd`/`meta`, `ctrl`/`control`, `alt`/`option`, `shift`).

### When conditions

Available context keys: `terminalFocus`, `terminalOpen`, `previewFocus`, `previewOpen`, `rightPanelOpen`, `modelPickerOpen`, `usagePageOpen`, `fileFocus`, `composerFocus`, `draftThreadRoute`, `turnRunning`, `composerEmpty`, `editableFocus`, `isMac`, `isWeb`, `isDesktop`. Unknown keys evaluate to `false`.

Combine with `!`, `&&`, `||`, and parentheses:

```json
{ "key": "mod+j", "command": "terminal.toggle", "when": "terminalOpen && !terminalFocus" }
```

> Outside the VS Code-like layout, `mod+1`–`mod+9` jump to sidebar threads on desktop only.

## Precedence

The last matching rule in `keybindings.json` wins, even across different commands. Place more specific rules after general ones.

## Commands with special behavior

- `thread.stop` (`Escape`): Interrupts the running turn when no dialog, menu, Find bar, or text input (except an empty composer) has focus.
- `thread.popout` (desktop only) opens the thread in its own window or returns it to the main window. Assign a shortcut to use it. It works in the VS Code-like layout.
- `thread.regenerateTitle`: Regenerates the focused thread's title (unbound by default).
- `thread.previousTurn` / `thread.nextTurn` (unbound by default): Jumps to the previous or next prompt in the open thread, like the minimap arrows.
- `thread.toggleRead` (unbound by default): Marks the focused thread's latest result read or unread.
- `chat.citeSelection`: Cites the text selected in an assistant message, like choosing **Cite** (unbound by default).
- `file.quoteSelection` (`alt+k`): Quotes the lines selected in the open file into the composer, like **Quote**, and keeps you in the file. With nothing selected, it adds a mention of the whole file.
- `thread.undo` (`mod+z`): Undoes recent sidebar actions (unpin, settle, snooze, archive, discard draft) within 5 seconds, including consecutive actions of the same kind.
- `navigation.back` (`mod+[`) / `navigation.forward` (`mod+]`): Moves through visited pages.
- On desktop, `Ctrl+Tab` (`thread.next`) and `Ctrl+Shift+Tab` (`thread.previous`) cycle through the sidebar in the same order as `mod+1` through `mod+9`. Browsers reserve these shortcuts for tabs, and in the VS Code-like layout they switch between recently used tabs instead.
- To switch by visit history, assign shortcuts to `thread.recent.next` and `thread.recent.previous` in **Settings → Keyboard → All shortcuts**. With a Ctrl shortcut, hold Ctrl to see the list, press Tab to move, then release Ctrl to open the selected thread. Press Escape to cancel.
- `chat.new` / `chat.newLocal` / `chat.newWithoutProject` (`mod+alt+n`): Start new threads using your [new-thread defaults](./thread-sidebar.md#start-a-thread) or [without a project](./thread-sidebar.md#start-without-a-project).

## Reserved and platform shortcuts

- `mod+w` (desktop) closes the focused terminal, the selected range of right-panel tabs, or the active tab if there is no range. The VS Code-like layout [closes tabs instead](#chat-panes). On web, browsers intercept `mod+w`. Rebind `rightPanel.close` and `terminal.close` to a shortcut such as `alt+w`.
- `mod+shift+t`: Reopens the last closed panel tab (files, diffs, PRs, browsers, devices) in order. Browser tabs reopen as fresh sessions. Rebind on web if your browser intercepts it.
- Keep `!terminalFocus` when remapping shortcuts that shouldn't intercept terminal input. `sidebar.toggle` ignores `Ctrl+B` inside terminals so `tmux` keeps its prefix (`Cmd+B` still works on macOS).

## Desktop quit shortcut

`Cmd+Q` (macOS) or `Ctrl+Q` (Windows/Linux) defaults to **Hold** mode: hold for 1.2 seconds or press twice within 500 ms. Change this in **Settings → Keyboard → Quit shortcut** to **Right away** or **Press twice**. Quitting from the application menu always exits immediately.
