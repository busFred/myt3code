# Environment authentication

The environment issues its own sessions and enforces their capabilities. Cloud identity and relay
credentials belong to a separate trust boundary, described in [T3 Connect](./06_t3-connect.md). A relay
token is never an environment login. See [SECURITY.md](../../SECURITY.md) for the overall threat
model.

## Scoped sessions and delegation

- **Narrowing only.** Pairing delegates a set of scopes. Exchanging a bootstrap credential can
  narrow a grant, never widen it. Client labels and device metadata have no authorization role.
- **`access:write` hands out what the session holds and revokes anything.** Every route that
  returns a credential to the caller requires `access:write` and every scope that credential
  carries: a pairing link, an MCP sign-in approval, a link code from a linked environment, and a
  guest link (which reads a thread). Revoking is not capped by the caller's scopes. Admitting a
  T3 Connect device is not delegation; see [T3 Connect](./06_t3-connect.md).
- **Why the default grant includes management scopes.** `terminal:operate` and
  `orchestration:operate` already grant OS-user execution (which can invoke `t3 auth session issue`),
  so withholding access or relay management from the default grant would not be a real boundary.
  Narrower clients receive explicit scopes.
- **No recoverable secrets in read models.** Only the creation response returns a raw pairing
  credential; access listings expose metadata only.
- **A device key groups, it does not prove.** Access listings name the key a session is bound to
  (a hash of its public half), so a client can show one device's sessions on several environments
  together. Each environment reports its own keys and could name one that never connected to it.
  Clients therefore use a shared key only to group rows: a revoke goes to the environments the
  user confirmed by name and to no other. Revoking a session bound to a key ends every session of
  that key on that environment; one without a key ends alone.
- **DPoP binding.** Browser cookies, bearer tokens, and DPoP tokens share the scoped session model.
  DPoP binds tokens to a client proof key; an invalid proof must fail rather than fall back to
  bearer auth. Plain paired DPoP sessions renew in place so live sockets and Sharing & access rows
  stay stable; T3 Connect, CLI, and desktop sessions never self-renew so revoking/unlinking cuts
  them off.
- **The session row holds the deadline.** Verification takes a session's expiry from its row, not
  the token's `exp`, so peer-link use, a renewing device, or `renew` (`t3 auth session renew`,
  `POST /api/auth/clients/renew`, `access:write` like revoke) can move it. Lengthening a session
  over HTTP also needs every scope it holds; shortening needs only `access:write`. The write is
  conditional on the expiry and window it read, and the automatic extensions on the window they
  read, so a concurrent shortening is never undone. A client renewing a peer link passes
  `expectedSubject`, so a misreported session id cannot renew another kind of session. Only a
  renewing device's token (`rnw`) is also bound by its own short `exp`. A live socket's or media
  stream's watcher wakes on any change to its session, so a shortening closes them on time. Renew
  refuses T3 Connect and desktop app sessions (`NON_RENEWABLE_SESSION_SUBJECTS`), whose short fixed
  lifetimes are what make unlinking Connect or rotating the desktop secret cut them off.
- **Pairing links can set a session lifetime.** A duration (at most 100 years) or never, for
  browser, bearer, renewing-device and peer-link sessions, never T3 Connect or the desktop app. It
  is stored on the row as the session's window and `renew` replaces it, so a renewing device or
  peer link keeps sliding by the lifetime it was last given; a renewing device's window is at
  least its one-hour token. Never is a fixed far-future expiry (`NEVER_EXPIRES_AT_MILLIS`,
  9999-12-31), not a null, so every `expiresAt` field, token claim and `expires_at > now` query
  keeps working; `isNeverExpiring` tests a threshold because a linking side derives its copy from
  `expires_in`. Extending never moves an expiry earlier; only `renew` can. Browsers keep a cookie
  at most 400 days, so the session endpoint sets it again, capped, when the row no longer matches
  the token's expiry; a browser renewed from another device keeps its old cookie until it next
  loads the app.
- **Fork schema lives outside the numbered migrations.**
  [ForkAuthLifetimes](../../apps/server/src/persistence/Migrations/ForkAuthLifetimes.ts) adds the
  lifetime and window columns and the invite table idempotently after the numbered migrations, so
  a fork id never hides upstream's next migration. An upstream migration that rebuilds
  `auth_sessions` or `auth_pairing_links` would drop the columns: lifetimes and windows reset to
  the defaults, expiries survive.
- **App invites.** A client that links two environments can leave an invite for that machine's
  desktop app to connect to the other ([AppInvites](../../apps/server/src/auth/AppInvites.ts)). The
  app adds it without asking, so leaving one needs every standard scope, and clients leave one only
  when the app's environment has a full-access link to the other: the code is a standard one, and
  anything narrower would hand the app more than the link allows. Its code lives in the secret
  store like a peer link's token, the access stream lists invites without it, and both last at
  most a day. Invites list only https, loopback and Tailscale addresses, the rule peer links
  follow. Only a desktop app session takes invites, each once: `desktop-bootstrap`, or
  `desktop-service`, which only the local `t3 pair --desktop-service` can mint. A newer invite for
  the same environment replaces the pending one; creating, revoking and taking run one at a time.
  Invite changes reach the access stream as a fresh snapshot, because older clients cannot decode a
  new event type.
- **"My machines" is a view, not a membership.** Being on the list grants no access: a server's
  `ownMachines`, which the app writes, only says with whom it exchanges settings. The
  settings window builds it from what each connected machine reports to a client with
  `access:read`, and every change is that client using its own sessions on today's routes
  ([`settingsWindow/machines`](../../apps/web/src/settingsWindow/machines)). `proofKeyThumbprint`
  on a listed session groups one device's sign-ins across machines; it proves the same key, not
  whose device it is. Which computer an unproven client is on is the user's word, kept on that
  device, and only changes where the row is shown.
- **Full rights on a server never make it the user's own.** The server picks them. `isOwnMachine` is
  the app's own machine and the ones the user confirmed on that device; nothing else gives settings
  to the app or gets them from it.
- **A removal is remembered for good.** `machine.removed` entries travel with `everywhere`, so a
  device that was off for months drops the machine too, before it shares anything: at the start an
  app shares with others only once the confirmed machines on their way have answered or had ten
  seconds. A mark only takes a machine off, a machine's word about itself never counts, and only the
  user's own tick or adding it by code takes one back.
- **A connected machine is believed only about itself.** Any server can be hostile, so what one
  reports never decides about another: the app's own key comes from its key store, a removal takes
  the removed machine's word for its links and nobody else's, and links never tick a machine in
  "These are my machines". Nothing ticks by itself once Confirm can be pressed: rows arrive while
  the screen is open.
- **A removal is finished by the client that started it.** It keeps the record on its own device
  and counts a machine as done only after reading that machine's lists again. The note in `everywhere`
  can be written or erased by any confirmed machine, so other clients only show it and stop linking
  that machine by themselves; acting on it takes a click, and anyone can stop it, as its device may
  be gone. When a waiting machine
  is done, the others are read once more, since the removed one could come back through it.
  Without `requireConnectDeviceApproval` a removed T3 Connect device signs straight back in, so
  the removal offers to turn it on.
- **Sending skills is a person's click.** `agentFiles.unsent`, `checkSend`, `send` and
  `updatePlugins` need `terminal:operate` (the count needs `filesystem:read`), and
  [`RpcAuthorization.ts`](../../apps/server/src/auth/RpcAuthorization.ts) takes only
  the sessions of apps (`APP_SESSION_SUBJECTS`), so links, outside clients and `t3` commands get
  none, whatever rights they hold, and `t3 auth session issue` gives out no such subject. This can't
  stop an agent with a free shell: it can run Git itself or sign in with a pairing code. Never add an
  MCP tool, a scheduled task or a CLI command for them. A send runs the user's own Git with their
  hooks, signing and sign-in, but without T3 Code's and agents' variables and with prompts off; what
  Git says is cleaned of passwords before it is shown. An administrator's limits on accounts hold:
  only accounts that are switched on are updated. Traps:
  - Nothing writes over a user's file except the version text. A commit is taken back only while
    branch, index and files are as it left them, or saved text could be lost. Otherwise it stays and
    the next send goes on from it.
  - The version is raised against what was pushed last, so a send that ended halfway never raises
    it twice.
  - The person sees every commit that goes along: a repository inside with commits of its own has to
    be ticked with its files, earlier commits are listed with theirs, and a commit made after the
    list was shown stops the send.
  - Whether a push arrived is asked at the push address. "Not certain" keeps the commit; only a clear
    no may be called "nothing was sent".
  - The count runs for anyone who may read files, so it starts none of the programs that the
    repository's configuration names (`OnlyLooks`). Submodules are asked one by one, as Git asks
    them without those settings.
  - An old Codex copy is put back only when a note says that a swap was going on, or one the user
    deleted would return.
  - Codex's copies are plain folders without a mark. Only equal contents prove one, so the known
    versions are read before Claude's update replaces them.
- **WebSocket tickets and per-RPC authorization.** Bearer and DPoP clients mint short-lived tickets
  over authenticated HTTP so long-lived tokens never appear in socket URLs. DPoP RPC tickets stay
  proof-key bound at upgrade. A successful handshake grants no extra authority: every RPC declares
  and checks its required scope in [`RpcAuthorization.ts`](../../apps/server/src/auth/RpcAuthorization.ts).
- **Secret references need `providers:manage`.** A request that names a secret for the server to
  read needs `providers:manage` on top of its method's scope, whether the reference is saved in
  settings or used once, as in a secret request answered with a reference. Typed values need only
  the method's scope. Clients hide the secret provider picker from sessions without it.
- **Project scripts need `orchestration:operate`.** The host runs a saved project script itself,
  on worktree creation and on settle, so saving one needs `orchestration:operate` on top of
  `settings:write`, whether it arrives in a settings patch or a project update. A scheduled
  task's gate script is the same kind of host command and rides on the task's
  `orchestration:operate` save. Agents set one under the rule below.
- **Backward-compatible scope evolution.** Token exchange intersects requested scopes with the
  pairing grant, dropping retired/unknown names and failing before consuming a link if none remain.
  Stored grants are never expanded when scopes split. Auth responses preserve legacy `scopes`
  alongside exact `permissions` so older clients and servers stay compatible.

## Non-standard principals

- **Guest links are not sessions.** [GuestShareService](../../apps/server/src/guest/GuestShareService.ts)
  issues HMAC tokens bound to one share in the thread projection—never `SessionStore` rows—so no
  RPC, WebSocket, or MCP route can accept one. Closing, replacing, or archiving the share revokes
  every token. Guest routes also require T3 Connect to still serve the link's hostname (never rely
  on the request `Host` header alone).
- **MCP clients (`mcp-client`) are a separate audience.** Outside agents authenticate on `/mcp` via
  PKCE OAuth ([McpOAuth](../../apps/server/src/auth/McpOAuth.ts)), with stateless client
  registration so unauthenticated callers cannot grow server state. Users grant read-only access or
  a runtime-mode ceiling rather than raw scopes. Every non-`/mcp` HTTP and WebSocket route rejects
  `mcp-client` sessions (except the read-only thread relay and client-pairing routes restricted to
  [peer links](./05_remote.md#peer-links)). Every MCP tool must statically declare its access level in
  [`McpToolAccess.ts`](../../apps/server/src/mcp/McpToolAccess.ts), and thread-only tools must still
  refuse outside callers in handlers—hiding from tool listings is only discovery. A workflow run
  picks its own modes, so only a caller at the broadest mode a thread may run in here (full access,
  or an administrator's ceiling below it) can start or change runs, change what workflows store, or
  read webhook paths. Narrower callers can still read runs.
- **Local MCP commands belong to one provider session.** Only its current credential can use its
  gateway routes. Worktrees of the same project share discovery replies on disk. Keep credentials,
  command arguments and environment settings out of those files.
- **A project's worktree layout commands run only as a person approved them.** The commands come
  from the project folder's `t3.json` and run as the server's OS user, so each runs only after a
  client session holding `terminal:operate` approved its exact text for that project.
  [`TaskFolders`](../../apps/server/src/workspace/TaskFolders.ts) is the only place they run and
  checks the approval, managed policy, and who asked at every run. Recording an approval is a
  client RPC only: `t3code/no-layout-command-approval-writes` keeps the write side out of every
  other module, MCP tools included. For an agent's own worktree request, a thread below Full access
  gets neither these commands nor the project's setup script, approved or not. The asking thread's
  modes are read when each is about to run, a thread recorded above the administrator's
  `maxRuntimeMode` is not in Full access, and neither is an asking thread that can no longer be
  read. A command that waited for another one's turn is checked again, who asked, file and
  approval, before it starts; one refused then ran nothing, so the project's `remove` does not run
  for it either.
- **A repository's push hooks run for an agent below Full access only as a person approved
  them.** `pull_request_create` pushes as the server's OS user, and Git would run the checkout's
  `pre-push` and `reference-transaction` hooks, which the agent may have written. By the rule
  above for who is in Full access, a thread below it gets every Git command of that call with
  hooks off (`GitVcsDriver.RepositoryHooks`), except the push itself once a person approved the
  hooks by a digest of their contents. Hooks are the files in the hooks directory and the ones
  Git's configuration defines (`hook.<name>.command` with `hook.<name>.event`, which Git 2.54 and
  later run, read from every configuration file Git reads and whatever those include). Off means
  `-c core.hooksPath=/dev/null` on the command line, which every supported Git honors, and
  `hook.<name>.enabled=false` for each configured hook. The driver reads the hooks again as its
  last step before starting that push. If they are not the approved ones, nothing is pushed and
  the person is asked about the hooks as they are now; if none is left to run, the push goes ahead
  with hooks off and no request. A hook file or a setting that cannot be read (anything but a
  missing file) fails the push: unknown never counts as no hook.
  The approved push gets a hooks directory of its own for as long as it runs, made under
  `push-hooks` in the server's state directory (outside every checkout, and not the system temp
  directory), holding one launcher per approved hook that starts the hook by its own path (so
  husky's `$0`-relative lookups still work); a file that appears among the repository's hooks
  during the push is not run, and every configured hook but the approved ones is disabled. Git
  skips a hook file it may not execute and pushes without it, so before Git starts the driver
  writes one more script there the same way and runs it. Unless that script ran and exited 0
  (the directory is on a `noexec` mount, the run was refused, or it did not end in time), nothing
  is pushed and the tool says the hooks could not be started. That is checked for the launchers
  only: a hook the launcher cannot start in turn fails the push in Git, as any failing hook does.
  Windows has no such permission and is not checked. The digest covers what it names and no more: each configured
  hook's name, command and the points of the push that start it, each hook file Git starts and, where that file is the shim husky 9
  and Vite+ install (`. "$(dirname "$0")/h"`), the runner `h` beside it and the script of the
  hook's name one directory up, such as `.husky/pre-push`. A named file edited after that last
  read and before Git starts it runs as edited, as does a configured hook added in that time.
  Only hooks are limited: other programs Git's configuration can name for a push, such as
  `core.sshCommand`, a credential helper or a remote helper, run as configured.
  The tool asks by MCP elicitation
  ([`McpClientInput`](../../apps/server/src/mcp/McpClientInput.ts)): a sessionless client is
  answered with the request and calls the tool again with the reply, so a handler that asks must
  be safe to run from the start twice. It reads that reply before any push
  (`McpClientInput.answered`): a decline pushes nothing, whatever the hooks are by then. A call
  asks at most three times; the request's state carries the count, so it holds across a
  sessionless client's calls. A client that cannot be asked gets the push with hooks off.
  The Claude and Codex adapters never answer a request T3 Code's own tool made, whatever the
  turn's runtime mode and whatever was allowed for the session: it always reaches the person.
  In those threads the approval is the person's answer in the app, not the client's reply. The
  request is kept with the thread's MCP session under an id of its own and the state it was
  asked for; the adapter, which receives the person's pending-request response, leaves the
  answer with the thread's requests that ask that message; and the tool pushes only when the
  request the reply names (by the id in its state) holds an approval for that state. That reads
  the request once and ends it. A reply of "accept" for a request the person did not approve,
  or one that is gone because the server restarted or the thread's session was replaced, pushes
  nothing: the tool fails saying T3 Code has no approval from the person, and the next call
  asks again. A decline or cancel in the reply pushes nothing whatever the app recorded.
  For a client T3 Code shows no request for (an outside MCP client that declared elicitation,
  or a provider whose adapter does not pass on the person's answer), the client's reply is all
  there is and is taken as the person's answer.
  What those files go on to run, such as a package script or a file they source, is not part of
  the digest, so an approval is for the named files and not for everything the push executes.
- **An agent's gate script is the choice of a caller in Full access or of a person.** A scheduled
  task's gate script runs as the server's OS user, outside every sandbox, again and again and after
  the agent that set it is gone. So `schedule_task` checks the caller whenever a save changes the
  script's text or the thread or folder it runs in, even if the call does not mention the script
  (binding the task to the caller's thread, or repeating a creation): `./check.sh` in the agent's
  own worktree is the agent's file. By the rule above, Full access sets it, for an outside client or a
  link too, whose limits are the narrower of the grant and the calling agent's modes. Below it a
  person is asked, as for push hooks, but only their answer in the app counts
  (`McpClientInput`, `inAppOnly`): an outside client, or a provider that cannot show the request,
  could answer for them and is refused. Plan mode is refused, and links below Full access never
  reach it. Changing the prompt, schedule or pause, and removing the script, need no such right. Traps:
  - After the person answered, the save starts over, and the approval counts only for the same task,
    script, thread, folder and watched file. A save also fails if the script, its thread or its
    place changed after it was checked.
  - The approval covers the text, and at most one file behind it. When the whole script is one plain
    call of a file in its folder (`./check.sh --all`, `python3 check.py state.json`), that file's
    digest is stored with the place and read again before every run
    ([`gateFile`](../../apps/server/src/scheduledTasks/gateFile.ts)); a changed, new or missing one
    stops the gate. Nothing is watched for any other script (`&&`, `|`, quotes, `$`, options before
    the path, a name from the PATH), nor on Windows, since the text does not tell for sure which file
    runs, and the question must not name a wrong one. Not covered either, and the question says so:
    what the file runs or reads in turn, a file over 4 MB, and an edit between that check and the
    run. A script set in Full access has no digest: that agent may change the file anyway.
  - The file is read only when a person will be asked, so never for a caller in Plan mode or Full
    access. It is an agent's file: a pipe, an endless `/proc` file or a slow folder must not hold the
    server, so the read counts its bytes and has a time limit.
  - An agent's script is stored with its thread and folder (`gate_place_json`) and does not run
    anywhere else, since an agent below Full access can still move its own thread to a worktree. A
    script a person writes in the form has none and follows the thread, as it always did. A save
    in the form that leaves an agent's script and place alone approves nothing: it stays held to
    what was approved. Moving the task there moves the script, with the file of that moment.
  - The phone apps send the script with every save, also one an agent has removed or replaced since
    the form opened. `gates_retired_json` keeps those with their places, so the old text comes back
    held as it was, not as the person's own. A person who removes the script clears it.
  - A linked machine is asked whether its `schedule_task` lists `gateScript` before the call goes:
    versions before v0.1.10 take links and drop arguments they do not know.
  - The form is a one-line field, so an agent's script is one line without control characters.
  - A script can hold a token: only a caller that may edit the task reads it back.
- **Peer-link routes: client pairing and secret copy.** Two `/api/peer-link/*` routes act for a
  client of the linking environment, and only for a full-access link with no administrator ceiling
  below full access on the linked side: such a link's agents already run as that machine's user and
  could run `t3 auth pairing create` or edit its settings, so neither route adds power. The linked
  side enforces this itself, refuses any request with an `Origin` header, and accepts only the
  link's own session. Both stay human-triggered RPC/HTTP routes, never MCP tools, scheduled tasks
  or CLI commands, so no agent can trigger them.
  - _Client pairing_ mints a one-time client pairing, never with more scopes than the client holds
    on the linking side. It also mints a code that links another environment at a chosen access
    level; the linking side's RPC requires the caller to hold that level's scopes.
  - _Secret copy_ (`settingsSecrets.copyToLinked`) pushes one saved secret from the linking side to
    the same slot on the linked side. It is a push because a route that returned stored secrets
    would be a new read surface; the receiving route is write-only. The caller needs
    `settings:write` and `providers:manage` on both sides (forwarded scopes are checked there). The
    linking side reads only the user's stored value, never a policy-pinned value or a reference,
    and first asks without the value. The value is sent only after the linked side says it would
    accept it: same slot owner, same destination for URL-bound keys (as `withoutRedirectedSecrets`
    rules), not locked, `replace` if it already holds a value, and the request did not reach it
    through a Cloudflare edge (`cf-ray`, or its own T3 Connect tunnel hostname). Connect ends TLS at
    that edge, so a relayed address is skipped. The write goes through the ordinary settings writer.
    The value stays `Redacted` and no failure cause is logged or returned on either side, because
    an HTTP client error carries the request body.

### Desktop frontend selection

The [native picker](../../apps/desktop/src/window/DesktopFrontendPicker.ts) authorizes code and future edits to run with the desktop bridge and the existing app origin. Keep this decision outside renderer IPC, synced settings, deep links and agent tools. The desktop preference pins a canonical build folder or a development server origin and worktree public key. A URL alone cannot establish which checkout now owns a port.

The [Vite plugin](../../apps/web/vite/desktopFrontend.ts) keeps its signing key outside the served tree. The [desktop proxy](../../apps/desktop/src/electron/FrontendServer.ts) verifies fresh proofs for the connection and assets before serving them on the desktop origin. Vite hot reload notifications use the normal WebSocket, so use a trusted network. After a disconnect, the desktop keeps the override and reconnects only to the same pinned key. Once it installs the new instance, new requests reject the old one; per-request challenges already stop replayed proofs. The renderer can check whether an override is active and restore the bundled frontend. Only the native picker can select a new source.

### Reusable dev credential

Web development servers can accept a fixed `T3CODE_DEV_AUTH_TOKEN` across worktrees and ports on one
hostname (see the [development runbook](../operations/00_development.md#reusable-dev-credential)). It
grants administrative access and is ignored by desktop and non-development servers.

Each environment hashes the value into its own database record and keeps independent SQLite state,
signing keys, and revocation state. Normal credentials always take precedence: a rejected normal
credential never falls back to the reusable dev credential.

## The environment is the filesystem boundary

Projects are organizational boundaries, not filesystem sandboxes. `filesystem:read` permits reading
any file the server's OS user can read (for example, artifacts an agent writes in a temp directory,
or a folder a worktree links in from outside it). `filesystem:write` stays inside the workspace root, symlinks
included; see [`WorkspaceFileSystem.ts`](../../apps/server/src/workspace/WorkspaceFileSystem.ts).
Saving a file outside it is a separate method that needs `terminal:operate`: such a file can be a
shell profile, so the save grants what a terminal already does. Keep the two apart, or a client that
may only edit projects could take over the OS account.

Signed asset URLs are bearer credentials for a single canonical file, rechecked by device/inode
identity on serve ([`AssetAccess.ts`](../../apps/server/src/assets/AssetAccess.ts)). They never
grant access to sibling files, with one exception: the URL of an HTML page opened from a workspace
also serves the files that page loads (styles, scripts, images, media, fonts and other pages) from
the page's own folder and the folders below it. It serves no hidden file, and no file that a link
in that folder points to outside it. Because `filesystem:read` is checked only at mint time, an
issued URL remains valid until it expires even if the session or grant is revoked.
