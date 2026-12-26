# Appearance and themes

Customize T3 Code's theme, light/dark appearance, math rendering, motion, and custom CSS. On web and desktop, changes apply on all your machines. On mobile, they are saved on the device.

## Switch themes and appearance

- **Web and desktop**: Open **Settings → Look → Theme** to choose light, dark, or system mode, and **Browse themes** there to choose a theme. Select the light or dark preview on a theme card to pair different themes with each mode.
  - Open theme picker from anywhere: `Cmd+Option+A` (macOS) or `Ctrl+Alt+A` (Windows/Linux), or **Change theme** in the command palette.
  - Cycle System / Light / Dark: `Cmd+Option+Shift+A` (macOS) or `Ctrl+Alt+Shift+A` (Windows/Linux), or **Change appearance** in the command palette.
- **Mobile**: Open **Settings → Appearance**. Mobile uses its own themes and text/code/terminal preferences and does not follow environment themes.
  - On Android 12+, **Material You** pulls colors from your wallpaper (configurable separately for light and dark), and **Material You Layout** controls Material You shapes and spacing independently of the theme.

To replace the desktop interface with your own build or try live edits, see [Custom frontends on desktop](./custom-frontends.md).

## Layout

On web and desktop, choose **Settings → Advanced → Experiments → Layout → VS Code** to switch to a sessions list with nested chats. Each group can hold tabs from any session. There is no right panel: files, diffs, terminals, browsers, and other tools open as tabs beside your chats. Choose **VS Code Modern** in the theme picker to match VS Code's colors in light or dark mode.

The chat header shows changes, linked pull requests and issues, and machine load. The machine, folder, and branch are below the composer. In a started thread, click the folder to [move the thread](./thread-sidebar.md#move-a-thread-between-the-project-folder-and-a-worktree) or copy the path. Double-click the title to rename the thread. The **⋯** button opens the project in your editor or file manager, finds text in the thread, and has every action of the thread. Whatever does not fit in a narrow header moves into the same menu. Check context use in the composer or hover over **Usage** in the sidebar to see subscription limits.

In the sessions list the dot before the time of a row, and on project icons and chat tabs the dot on the icon, shows a chat's status: blue is working, yellow needs you, green is a new answer, red failed, and an empty ring waits for something else. Hover over the row to read the status, the agent and the machine. A project's dot shows its most urgent chat. Click the strip with the arrow at the left of a session to open its side chats, subagents and other items. Settled side chats and finished subagents fold into a **Settled** line under their session.

The list starts with the sessions that wait for you, then your unsent drafts and your pinned sessions. The projects follow. In the desktop app, the **Workspaces** tab beside **Projects** shows your workspaces instead; a dot on it shows the most urgent one while you look at the projects. The filter button filters the whole list.

The **Tasks** tab shows the [scheduled tasks](./project-settings.md#scheduled-tasks-and-webhooks) of all connected machines, next run first and paused ones last. A red dot marks a task whose last run failed; point at it to see why. Click a task to edit it, right-click it for **Run now**, **Pause**, **Open last session** and **Delete…**, and add one with **＋**. A workspace's window lists the tasks of its own projects.

A session that waits for you moves to the top of the list, and goes back to its place once you answer. Yellow means the agent stands still, blue means it goes on without the answer. The icon at the start says what it needs: an approval, an answer, something only you can do, or a look at a guest's message.

Press a pinned session and drag it to change its place; on a touch screen, hold it first. A line shows where it lands, and the list scrolls near its upper and lower edge. Dragged out of the list, it opens where you drop it. With the keyboard, press `Alt+Up` or `Alt+Down` on the row, or choose **Move up** or **Move down** in its menu.

A session can have more sections beside **Side chats** and **Subagents**, such as "Area leads". Ask an agent to put a thread in a section under another session. The thread can be in another project or on another connected machine, and shows only in that section. Right-click it and choose **Show in project list** to take it out. When the session above it is settled, snoozed, archived, deleted, or hidden by a filter, its threads return to their own places in the list. Settling that session does not settle them. The native layout and mobile keep listing these threads in their projects.

Click a chat to preview it. The next preview replaces the italic tab. Double-click the row or tab, or send a message, to keep it. Double-click a tab you already keep to give its group most of the window; double-click again to share the space evenly. Ctrl-click (Command-click on macOS) or middle-click to open a tab and keep it immediately.

The tabs are in the title bar, over the session list too. Groups side by side each have theirs over themselves, and a group below another one keeps its own row. Drag the window by the free room beside the tabs; a double-click there maximizes it.

Choose **+** in a group's tab bar to open a tool or a new chat in that group. A tool belongs to the group's current chat; hover over its tab to see which one. An empty group lists the same choices. Closing a chat leaves its tools open.

A thread has the same menu wherever you right-click it: in the sessions list, on its tab, or on its header. To cite selected text or ask about it in a side chat, right-click the selection.

Right-click a tab, or press `Shift+F10` on it, to close it, the others, those to its right, or all tabs in the group. You are asked once before terminals end. The menu also has actions for that kind of tab, such as **Copy path** for a file or **Duplicate** for a browser.

Drag a chat or tab into another group’s tab bar or center to open it there. Drop it on an edge to split the group in that direction. Alt-click (Option-click on macOS) or choose **Open to the side** to split to the right.

### Use several windows

In the desktop app, drag a tab onto **New window**, which shows at the bottom of the window while you drag, or out of the window. **Move to new window** in the tab's menu does the same. A session dragged from the list opens where you drop it: among a group's tabs, at an edge to split the group, or in a new window. The new window has its own groups, tabs, and splits, and everything works there as it does in the main window.

- Drag tabs between windows, onto a tab bar or the edge of a group. **Move to main window** in the tab's menu brings one back.
- A chat or tool is open in one place. Opening it again brings its window forward. Tools you open from a chat go to that chat's window.
- Closing a window returns its tabs to the main window. Chats and terminals keep running, and unsaved edits are kept. A window also closes with its last tab.
- Windows come back when you restart the app, with their tabs, size, and position. The tab you used last is in front. On Linux with Wayland, the system decides the position.
- Browser tabs stay in the main window. Settings open in a window of their own. The command palette opens in the window you use, and its actions apply to that window's chat.

### Workspace windows

A workspace has a window of its own, with its name before the tabs, and a session list. A session can be open there and in the main window at once: both show the same messages and unsent text.

- Make one with **＋** in the **Workspaces** tab of the session list. Tick its projects: a project is one row, and ticking it covers its copies on all your machines, also ones you add later. Two different repositories with the same name show their owner.
- Tick **No project**, the last row, for every session without a project, on all your machines and also later ones. Without it, such a session joins only when you add it or start it in the workspace's window.
- **Add a session…** in the same window adds single sessions, of any project or none. Or right-click a session, or several selected ones, and choose **Add to workspace**. **Remove from** the workspace takes such a session out again. A session that is there through its project leaves only with that project; you can hide it instead.
- A project or session on a machine that isn't connected stays in the workspace, in gray.
- A file, diff, or terminal opens in the window where you ask for it. If it is open in the other one, it moves. Browser tabs stay in the main window.
- The terminal at the bottom is in one of the windows. **Show here** brings it over.
- A tab you drag out of the workspace belongs to it and returns to it.
- Closing the window keeps its tabs for the next time. They do not go to the main window.
- `@` also lists files of the workspace's projects that are only on another of your machines, marked **on** and the machine's name. Pick one to add the project to the machine the chat runs on. When the clone is done, the file's path there takes the place of your `@` text; you can go on typing meanwhile. If you sent, changed or removed that text, or the file was never pushed, your message stays as it is and a notice says so. Projects that can't be cloned there, for example without a Git remote, are not listed.

### Keyboard

The **Chat Pane** keyboard commands use `mod+Alt+Shift`. Add `U` for **New Side Chat**, `O` for **Open to the Side** (starts a new session), `Right` or `Left` for **Focus Next** or **Focus Previous**, `W` for **Close**, and `M` for **Maximize or Restore**. See [Keybindings](./keybindings.md#chat-panes) for command IDs and platform keys.

## Message columns

On web and desktop, a wide chat can show its messages in columns, like a newspaper. Select the columns button below the composer (for example **2 × 65**: two columns, 65 characters per line) to set the number of columns and the line width. It changes only that tab; choose **Every chat** there to change them all, or **Reset** to go back to your settings.

- Read down a column, then continue at the top of the next. The newest message is at the bottom of the last column, and all columns scroll together. Scrolling up stops when the first message is at the top of the first column.
- Pictures, pages, diagrams and videos are not split between two columns. One stands whole in the column that would show more of it, and is at most about half a column high; a higher page or diagram scrolls inside, and its button opens it large. The other column says where it is; select that line to bring it there.
- A picture or diagram that is shown small or cut appears larger while the pointer rests on it. Move away, scroll or press `Escape` to close it; click to open it in the viewer. This also works with one column, in question cards and on attachments in the composer.
- If a chat is too narrow, it keeps its columns and shortens its lines, down to 40 characters. Below that it drops one column at a time, and the columns come back when there is room. Point at the button to see how many you chose and how many fit. In **Settings → Look → Chat** you can have it go straight to one column or take away one at a time instead, and set the shortest line. Each split pane decides for itself.
- To go back to the standard width, clear **Line width** in **Settings → Look → Chat**.
- The button is part of the [composer context](#composer-context). T3 Code's own layout may hide it in a started thread.

## Composer context

Git-backed projects show branch and worktree controls below the composer before the first message. The VS Code-like layout keeps them visible after the thread starts.

## Math

Web and desktop render LaTeX by default in agent replies and Markdown previews. Turn it off in **Settings → Look → Chat → Show math**. To enable it on mobile, use **Settings → Appearance → Render math** there.

- Supports `$…$`, `$$…$$`, `\(…\)`, `\[…\]`, and fenced `math` blocks outside of code.
- Currency like `$5 and $10` stays plain text; use `\$` to escape other literal dollar signs.
- Copying a formula or exporting a table preserves the raw TeX. The composer and sent prompts do not typeset math.

## Motion

Sidebars, the right panel, and the terminal drawer open immediately by default. Choose **Fast** or **Normal** in **Settings → Look → Theme → Panel animations** to enable transitions, unless OS reduced motion is enabled.

## Custom themes

On web and desktop, choose **Create theme** in **Settings → Look → Theme → Browse themes** to edit a palette, import a T3 Code or VS Code theme, or export your theme as JSON. An imported VS Code theme also colors code with its syntax colors, and in the [VS Code-like layout](#layout) the tabs and the title bar. A theme you imported before that keeps its look until you import the same file again.

### Custom CSS

Open **Custom CSS** in the theme editor for styling beyond palette colors. Custom CSS is saved with the theme and included in exports. The theme's palette and syntax colors apply on all your machines. Custom CSS stays on this device.

- Use `.dark` or `:root:not(.dark)` to target one appearance.
- Target `data-slot` and other `data-` attributes (such as `[data-chat-header]` or `[data-slot="button"]`) rather than class names, which change between releases.
- External resource loading (`@import`, `image-set()`, and non-`data:`/`#id` `url()`) is blocked for security. Use a [background image](#background-image) for full-size images.
- **Recovery**: If custom CSS hides something you need, run `t3 theme set t3-chat` on the server or press `Cmd+Option+A` / `Ctrl+Alt+A` to switch themes.

### Ask an agent

An agent running on the same machine as the server in **Full access** mode can restyle T3 Code for you (for example, "give T3 Code a solarized theme"). It publishes an [environment theme](#environment-themes) and switches connected web and desktop clients to it. Ask the agent to switch back to a built-in theme to undo. It can also arrange thread rows in the sidebar and the mobile thread list (for example, "put the branch on the top line and hide the project name"). Each device applies the layout once; your own later edits win (mobile: **Settings → Thread rows**).

## Environment themes

Environment themes come from the server serving your web app or the desktop app's local environment (or local [background service](./background-service.md) when the built-in local environment is off). Hosted `app.t3.codes` and remote connections do not apply them.

Select a published theme in **Settings → Look → Theme → Browse themes** to track server updates, or **Duplicate** it for an independent editable copy.

Manage the server default from the CLI:

```bash
t3 theme set nightfall   # Set default and switch connected/reconnecting clients once
t3 theme clear           # Remove the default without changing current client themes
t3 theme show            # List the default and all published themes
```

### Publish a theme

Save an exported theme JSON into `~/.t3/userdata/themes/` on the server (or `themes/` under your custom state directory). The filename sets the theme ID (e.g. `nightfall.json` → `t3 theme set nightfall`). Avoid reserved IDs (`system`, `light`, `dark`, or built-in theme IDs).

You can also use a minimal palette format—T3 Code generates the remaining tokens:

```json
{
  "name": "Nightfall",
  "appearance": "dark",
  "canvas": "#1a1b26",
  "accent": "#7aa2f7",
  "colors": {
    "terminalSelection": "#292e42",
    "error": "#f7768e"
  }
}
```

Include an optional `css` string for [custom CSS](#custom-css). Write updates atomically (temp file + rename) so clients never read a partial file.

### Background image

Place a JPEG, PNG, or WebP file (up to 16 MB) next to a published theme file with the same base name (e.g. `nightfall.jpg` beside `nightfall.json`), or ask an agent to set one. Reference it in the theme's CSS:

```css
[data-workspace-area="conversation"] {
  background: var(--theme-background-image) center / cover no-repeat;
}
```

Delete the image file to remove it.
