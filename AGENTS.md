# T3 Code, busFred's fork

T3 Code is a GUI for coding agents: a Node WebSocket server wraps agent CLIs (Codex, Claude Code, Antigravity, Muse and others) and serves the web and desktop apps. This fork is for one owner, who uses the VS Code-like layout on Linux and Windows. It follows [upstream](https://github.com/pingdotgg/t3code) releases.

**you** = the agent reading this. **owner** = the person who runs this fork. Other terms: [00_glossary.md](docs/internals/00_glossary.md).

## Owner decisions

- English only. Never translate, and never add or regenerate translation files.
- Stable releases only. Never offer or plan a nightly channel; upstream's nightly code stays switched off.
- No push, PR, tag, build for release or release without the owner's yes to that one.
- Show a mock-up before a visible design change, in T3 Code's existing style.
- The phone apps come from upstream. Never break what they read from the server.
- The full list, with checks: "Owner decisions a sync must never undo" in the `sync-upstream` skill. A new decision goes there in the same commit.

## The four ways to hurt yourself

1. **Killing by pattern.** Never `pkill -f`, `pgrep | kill`, or `kill` a PID you found by name, path or worktree. Your own process has this worktree's path in its arguments. Kill only a PID you captured at spawn, or the owner of your port from `ss -H -ltnp` after `/proc/<pid>/cwd` shows it is your worktree.
2. **Writing to the live install.** `~/.t3/userdata` is the owner's real database, in use while you work. Copying from it is fine. Never start a server on it, open it read-write, or clean it up.
3. **Baking in origins.** Never set `VITE_HTTP_URL` or `VITE_WS_URL` for dev. It silently breaks every remote browser.
4. **Loops without a limit.** A script that builds or replays data in a loop can fill the memory and get other agents killed. Cap it: `systemd-run --user --scope --quiet --collect --slice-inherit -p MemoryMax=4G -p MemorySwapMax=0 -- timeout -k 10 300 <command>`. After an unexpected kill (exit 137), make the job smaller before the next run.

## Before calling a feature or fix done

- **Entry points:** chat, Settings, command palette and keybindings.
- **Windows:** the main window and the ones a tab was dragged into. Use the element's own window and document, not the global ones.
- **Agents:** what a user can trigger is a service method that MCP tools can reach. Decide for each provider, even if the decision is "not supported". A new field on a user command reaches the matching tool's input too.
- **Reverse states:** every way in needs a way out and a way to see it.
- **Connections:** local, remote and tunnel, and several machines at once.
- **Docs:** fix guidance your change made wrong.

## Dev servers

Setup, ports, test data and sign-in: [00_development.md](docs/operations/00_development.md).

- Wait while `.t3/setup-running` names a live PID. With no `.t3/setup-*` marker, run `vp i` yourself.
- Start servers from your own shell so they end with it. Never detach them. Stop them with your harness's own stop.
- Copy test data in, never symlink it, and refresh `statev2.sqlite`, not `state.sqlite`.
- Extra worktrees go next to this one, not in `/tmp`. Remove them when done.

## Verifying

- While working: `vp test run <files>` and `vp run check <paths>`. Without paths the check takes about 12 GB of memory. Plain `vp lint` and `vp check` fail here.
- Before a push: `vp run check:changed`. Do not run repo-wide tests unless asked.
- Add a test only when it clears the bar in [15_testing.md](docs/internals/15_testing.md). None is fine.
- Try user-visible changes once in the real app with the `test-t3-app` skill and the free `Replay (dev)` provider. Subagents do not start dev servers.
- Before changing text that models read (instructions, tool descriptions), read [evals/README.md](evals/README.md).

## Where code lives

- `apps/server`: orchestration, providers, checkpoints. `apps/web`: React UI. `apps/desktop`: Electron around it.
- `packages/contracts`: wire types, no logic. `packages/shared`: helpers, no barrel file. `packages/client-runtime`: client state shared with mobile.
- `.repos/`: read-only copies of libraries. Never edit or import them.
- `docs/internals/` is numbered by area. Read the matching page before changing that area: 01 architecture, 02 Effect services, 03 providers, 04 auth and MCP, 05 remote, 07 updates, 09 connections, 10 web UI and windows, 15 testing, 16 performance, 17 scripts.

## Taste

- Find the real constraint, then build the smallest thing that makes the right behavior unsurprising. No extra scope.
- Complexity stays at the adapter boundary. Orchestration stays pure, UI stays dumb.
- Client changes use `createEnvironmentRpcCommand`, list protected methods in `CLIENT_GUARDED_RPC_SCOPES`, and gate UI with `permissionAtom`.
- Server features are Effect services using `Effect.fn("Service.operation")` with thin handlers.
- Components in `apps/web/src/components/ui` own their look.
- Inferred types over annotations, never `any`.
- No comments by default. Write one only for something the code can't show.
- React effects only sync with the outside world, and each says why.
- No endless animations, and nothing that sends more data than needed: speed is a feature.
- Internal docs hold decisions and traps the code can't show, never feature lists. No plans or notes in the repo.
- Conventional commit titles in plain words.
- If a rule here fights your task, say so and ask before breaking it.
