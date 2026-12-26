# Settings and project overrides

On web and desktop, Settings open in a window of their own, or in a browser tab of their own. A setting applies everywhere: on all your machines and in every project, until you make it different for some. Your machines share settings once you confirm them under [**These are my machines**](./remote-access.md#link-another-environment), one time on one of them; until then settings are only saved on this machine, and a notice on top of the settings pages says so. Type in **Search settings** to find one by name.

## Scope and inheritance

- **Different for some** (web/desktop): Choose **⋯** beside a setting and pick another value for a project or a machine. The line under the setting says where it differs. Settings of the app itself, such as the theme, can differ per computer. A setting without **⋯** cannot differ. **⋯** also takes a changed setting **Back to T3 Code's default**.
- **What a project or machine has of its own**: Open it in **Settings → Projects and Git → Projects** or **Settings → Machines → My machines**. **Different from everywhere** lists its values, and **Same as everywhere** takes one back.
- **Mobile**: Use the header filter to choose which environment(s) and project you are editing.
- **Inheritance order**: `Project override` → `Environment setting` → `t3.json` in the repo → `Built-in default`. Leave a setting on **Inherit** to defer to the next tier.
- **Per-project providers**: Open the account in **Settings → Agents → Accounts and models** and choose **⋯** beside **Use … in T3 Code** to turn it on or off for one project. Running turns finish; no new turns start on a disabled provider.

## Pin and archive projects

- **Pin**: Pinned projects sort first in project pickers, the command palette, the sidebar filter, and mobile (`mod+shift+p` on a highlighted row, or **Keep on top** on the project's page in **Settings → Projects and Git → Projects**).
- **Archive**: Choose **Hide** on the project's page in **Settings → Projects and Git → Projects** (mobile: **Settings → Projects → Organize**). Hidden projects leave pickers while keeping their threads, settings, and files; choose **Show again** there anytime.
- Pinning or archiving a project that exists on multiple machines requires all of those machines to be connected.

## Project icons and multi-repo projects

- **Icons**: On the project's page in **Settings → Projects and Git → Projects**, set an icon, emoji, monogram, or image (applies across checkouts). Without one, T3 Code generates a two-character monogram (or single CJK character) from the project name.
- **Multiple repositories**: See [Projects with several repositories](./multi-repo-projects.md).

## Worktree settings

Configure worktrees in **Settings → Projects and Git → Worktrees** (choose **⋯** to make a setting different for some projects or machines):

- **Projects inside another repository**: A project folder that sits inside a repository without being committed to it can't start a worktree; T3 Code names that repository's root instead of checking out the whole parent tree. Add the repository root as the project, or run `git init` in the folder and create an initial commit.

- **Branch names**: Choose a fixed prefix (default `t3/`), one that follows from your message (`feat/`, `fix/`), or your own instructions. With a fixed prefix, a thread or task that already has a title gets its branch name from that title. Falls back to the temporary branch name if generation fails or collides.
- **Submodules**: Defaults to **All**; set to **Top level** or **None** (or `"worktreeSubmodules"` in `t3.json`) for repos with heavy nested submodules.
- **Sparse checkout**: Set `"worktreeSparsePatternsPath"` in `t3.json` to a repo-relative file of Git sparse-checkout patterns (non-cone syntax; requires Git 2.35+; enables `extensions.worktreeConfig`). Set Submodules to **None** if you don't want submodules initialized under excluded paths.
- **Folder** (per machine): Set an absolute path (e.g. `D:\worktrees` or `~/worktrees`) to store new worktrees elsewhere. Existing worktrees stay where they are; cleanup covers both folders.
- **Fast checkout** (beta): Turn it on to start new threads sooner. On Windows and Linux, the worktree is prepared while you type the first message, and deleted after five minutes if you don’t send. On a Mac (Git 2.42+), new worktrees are cloned via APFS copy-on-write from a local cache, except for cross-drive paths, sparse checkouts, or Git LFS/filter repos.

### Storage cleanup

Enable automatic cleanup with **Delete old worktrees** in **Settings → Projects and Git → Worktrees** (off by default; runs on startup, on change, and hourly).

- **Triggers**: Inactive days, and under **More rules** days after settlement (`0` = next cleanup), merged PRs (including GitHub squash/rebase merges into the default branch), or settled/archived threads with no commits beyond the default branch.
- **Safety**: Active sessions and shared worktrees are never removed. **Keep them if they have** defaults to **Uncommitted changes** (protects tracked edits and untracked files; removes ignored files like `.env`/build output). Choose **Any local files** (also protects ignored files except `node_modules`) or **Changed tracked files** (protects tracked edits only).
- **Kept worktrees**: When a worktree is due but stays for its local changes, cleanup still deletes what can be reinstalled or rebuilt: Git-ignored `node_modules` folders, and Git-ignored folders that the tool that made them tagged as a cache with `CACHEDIR.TAG` (such as Cargo's `target`). Every other file stays, including `.env`. With **Any local files**, only `node_modules` goes. An ignore rule must name the folder itself: a rule for its contents, such as `node_modules/*`, does not count. Folders that contain a Git repository stay, and so do installs that would free under 50 MB, such as pnpm packages that share disk space with the pnpm store. The thread shows a notice. Your setup script does not run again, so reinstall before you continue.
- **Delete with deleted threads**: Enable **More rules → When you delete the session** to automatically clean up safe worktrees once their last thread is deleted.
- **Scratch folders**: Inactive and settled rules also apply to [no-project scratch folders](./thread-sidebar.md#start-without-a-project) (skipped if they contain a Git repo or enabled scheduled task). Because scratch files aren't in Git, deleted files cannot be recovered.
- **Manual run**: Choose **Clean up** in **Settings → Machines → Storage and upkeep** to run the rules immediately on every connected machine. The line below it says when the last clean-up ran, what it freed and what it kept. Select it for the details.
- **Captures and logs**: **Delete old captures and logs** on the same page sets how long browser captures and rotated logs are kept.

## Keep the default branch current

Enable **Settings → Projects and Git → Git and pull requests → Pull automatically** to fast-forward clean default-branch checkouts from their configured upstream. Skips checkouts with local changes, untracked files, local commits, other branches, or no upstream.

## Scheduled tasks and webhooks

Create and manage scheduled tasks in **Settings → Agents → Automations** (web and desktop), in the **Tasks** tab of the session list (VS Code-like layout) or **Settings → Scheduled tasks** (mobile).

- **Schedules**: Recurring fixed-time schedules use the target environment's time zone. **Once** uses your local time zone (runs on reconnect if offline).
- **Destination**: Choose **Starts a new session**, **Continues the same session**, or **Same session, starting fresh**. Deleting a target thread deletes tasks bound to it.
- **Delivery** applies when runs continue a conversation in one thread. **Queue** waits for the current turn to finish. This is the default. Choose **Steer or start** to reach an agent that stays in one long turn. It sends the prompt to the active turn if the agent can accept it without interrupting work. It queues the prompt during approvals, questions, compaction, or a queue pause. Both modes start a turn if the thread is idle. Web and desktop show **Queued** while the prompt waits.
- **Settled threads**: Settling or archiving a thread, by you, an agent or a merged or closed pull request, pauses the interval and fixed-time tasks that run in it. They show **Paused while the thread is settled** and go on at their next normal time when the thread reopens; missed runs are not caught up. To let one run anyway, choose **Keep running** in the notice after settling, or turn it on again: it runs until the thread is settled the next time. Tasks you paused yourself stay paused. A thread settled for inactivity or after a quiet run does not pause its tasks, unless you then settle or archive it yourself. One-time and webhook tasks still run in a settled thread, but fail in an archived one. Tasks that start a new session each time are not affected.
- **Quiet runs**: A successful run with no reply (for example, a check that found nothing) moves its thread to Settled without a completion alert, even if the thread was active. The thread stays if, for example, it is pinned, snoozed, has auto-settle turned off for that thread, watches a pull request, or waits on you or on work. If that changes later, the earlier check does not settle it. A reply, a failure, or a question works as usual.
- **Gate script**: An optional shell line that runs before each timed run, without a model, in the folder the task works in. The run starts only if it exits `0`; any other exit code skips that run. If the script cannot run at all (it takes over 60 seconds, or a command is missing), the task shows the error, and after three such skips in a row one run starts anyway and says why. Agents can set a gate script too. It runs on your computer outside the agent's sandbox, so only an agent in **Full access** sets one by itself. Below that, Claude and Codex threads show you the whole script and its folder and wait for your approval; everywhere else, and in Plan mode, T3 Code refuses, and you can add the script here. **Your approval covers the script's text, not everything it runs**: the agent can later change files the script uses, without asking again. If the script does nothing but run one file in its folder, such as `./check.sh` or `python3 check.py`, T3 Code watches that file and names it in the question; if it changes, the script stops and the task shows an error. It watches nothing for longer scripts, for commands like `npm run check`, or on Windows, and never the files that one file uses. An agent's script also runs only in the folder it was set for. After either error, have the agent set the script again, which asks you, or remove it in the task's form, save, and add it back yourself. Changing only the task's title or schedule approves nothing. You can change or remove any script in the task's form.
- **Controls**: Edit, pause, resume, run now (except webhook tasks), or delete from the list.

### Webhook automations

Choose **On webhook** as a task's schedule to trigger runs from external services (e.g., GitHub PR or CI events). A public URL requires a [T3 Connect](./remote-access.md) tunnel; click **Rotate** to invalidate and replace the URL.

- **Prompt placeholders**: Insert `{{body.path}}`, `{{headers.name}}`, `{{query.name}}`, `{{body}}`, or `{{request}}`. Missing values render empty.
- **Untrusted input protection**: Placeholder values are wrapped in `<webhook-data-…>` tags, and `$`/`@`/leading `/` tokens are neutralized so untrusted payloads can't invoke skills or commands.
- **Signatures** (web/desktop setup): Enable **Require signature** to verify HMAC signatures (for GitHub, keep `x-hub-signature-256`, hex, and `sha256=` prefix with the same secret and `application/json`).
- **Filters**: Add conditions (using paths without braces, e.g. `headers.x-github-event` equals `pull_request`, or `body.action` is one of `opened, reopened`). All filters must match; non-matching requests are logged as **Filtered**.
- **Deduplication & coalescing**: Set a **Duplicate request key** (e.g. `{{headers.delivery-id}}`; ignores repeats for 7 days) or a **Coalesce key** with a 10–3600s window (default 120s; runs once with the latest payload when the window closes). Coalesced updates are rate-limited to 60/min (`HTTP 429`).
- **Offline delivery**: By default, offline environments return an error. Enable **Settings → Machines → Network → Hold webhooks while offline** to buffer T3 Connect webhooks for up to 24 hours, and optionally set **Skip requests older than** on the task.
- **Debugging**: Open **Deliveries** from a task's menu (web/desktop) to inspect recent payloads and rendered prompts.
