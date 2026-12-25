# Remote architecture

Each connection joins a client to one environment over HTTP and WebSocket. Direct access, Tailscale,
SSH, and T3 Connect change how the client reaches the server; they do not introduce a different
execution model.

## Identity is independent of the route

- An environment keeps its ID across restarts and endpoint changes. Repository identity can
  correlate clones across environments (preferring `upstream` for PR features, grouping forks by
  `origin`), but work never silently crosses environments.
- [Environment ID initialization](../../apps/server/src/environment/ServerEnvironment.ts) publishes
  atomically and retains repair state so concurrent initializers choose the same winner; do not
  sweep that recovery state as temp cleanup.
- **Routes are untrusted hints.** Only the connecting client can prove reachability. Never fall back
  to loopback when a shareable endpoint is unavailable (loopback names the client's own machine).
  Verify a direct or learned route answers as the expected environment before sending credentials,
  and never let a token paired over HTTPS downgrade to plain HTTP.
- Pull request routing trust covers the saved route set: adding or changing a route revokes trust;
  reordering does not.

## Peer links

A [peer link](../../apps/server/src/peer/PeerLinks.ts) lets one environment's agents work in another
by signing in to the target's `/mcp` as an ordinary OAuth client (`t3code-peer-link`). The receiving
side lists and revokes it in Sharing & access like any other session, and owns its expiry/renewal.

- **Mode ceilings always narrow.** Forwarded calls carry the calling agent's modes in
  `T3-Mode-Limit`, which the receiving `/mcp` can only intersect downward with the link's approved
  access.
- **Non-full-access links are fenced by `linkOrigin`.** Threads launched by a peer link (and their
  derived forks, subagents, and spawned threads) carry an immutable `linkOrigin` stamp enforced in
  shared access rules ([`mcp/linkOrigin.ts`](../../apps/server/src/mcp/linkOrigin.ts)). Below full
  access, linked work can mutate only threads with the same origin, cannot touch projects, settings,
  scheduled tasks, or further links, and skips project setup scripts and worktree layout commands
  (in a project that declares a layout, a worktree launch or handoff for such a thread fails;
  restoring a missing folder brings back plain checkouts). Full-access links are not fenced because
  their agents already run as the receiving OS user. Being unfenced only answers who asked: a
  layout command still runs only with a person's approval of its text, and for an agent only from
  a thread in Full access, both checked in
  [`TaskFolders`](../../apps/server/src/workspace/TaskFolders.ts) at every run.
- **`allowLinkedAgents` is a preference.** Off, `/mcp` answers link sessions with the same 403 as a
  managed policy that turns links off. The other link routes still work, so a full-access link can
  still sign a client in here: it keeps agents away, not a hostile machine.
- **The receiving side owns the deadline.** The linking side stores the `T3-Link-Expires-At` each
  call returns, earlier or later, only while the link still holds the token it was for, and never
  extends a link on its own. A call goes out even after the stored expiry passes, so a renewal
  there takes effect at once; `POST /api/peer-links/refresh-expiry` asks for it right after one.
  The pairing code can give the session another lifetime or never; renewal slides by it and never
  moves an expiry earlier. The linking side reads the session id from its token's signed but
  unencrypted claims and reports it as `peerSessionId`, so a client with access on the receiving
  side can renew that session there.
- **A link back is a second link.** Each is made as a single link is, with a code minted on the
  side being linked to ([`linkBatch`](../../packages/client-runtime/src/linkBatch.ts)). The web
  client can leave an [app invite](./04_environment-auth.md#scoped-sessions-and-delegation)
  ([`appInvite`](../../packages/client-runtime/src/appInvite.ts)) when the link back is full
  access. `t3 environment link --bidirectional` links through `POST /api/peer-links/link`, which
  keeps a link a side already has rather than replacing its working token. It
  checks that the other side has renew, spends one standard code for a session that must manage
  access there, shortened to minutes, and has the other side link back. Linked environments are
  always on since 0.1.16; `POST /api/peer-links/enable` and the link's `enableLinkedEnvironments`
  stay only so a machine on an older version can still ask, and turn nothing on.
- **Namespace idempotency keys.** All callers on the linking side share one session on the receiving
  side, so idempotency keys must be hashed with the caller's namespace before forwarding.
- **Clients read linked threads as standard thread streams.**
  [`PeerThreadRelay`](../../apps/server/src/peer/PeerThreadRelay.ts) proxies the same stream format
  read-only so there is no second transcript schema to maintain.

## Updating skills on every machine

After a [send](../../apps/web/src/settingsWindow/agentFiles/send), the app that sent asks each of the
user's machines itself and keeps the open ones on its own device, as a removal does. No machine makes
another run something: a wanted version in the shared settings could be written by any of them. A
request names a marketplace and plugins, never an address or a path, so a hostile machine can at most
make others fetch what they already have from where they already get it.

## Hosted web is a client

The hosted web app stores its connection catalog in the browser and connects directly to each
environment without proxying traffic. A [hosted pairing URL](../../apps/web/src/hostedPairing.ts)
puts the backend target in the query and the pairing secret in the URL fragment so the secret never
reaches the hosted origin, then strips it from history.

## Desktop previews tunnel loopback

A desktop webview for a remote environment keeps `localhost` URLs and tunnels loopback connections
through `/api/preview/tunnel` on the environment's own origin:

- **Fixed SOCKS5 proxy, not PAC.** Chromium ignores PAC scripts for loopback hosts. Use a fixed
  proxy that routes only loopback through the tunnel (excluding link-local addresses) and never
  falls back directly—a failed or disabled tunnel must error rather than silently load the
  reviewer's own localhost.
- **Media tickets and local-owner check.** Desktop main holds no environment credentials, so the
  renderer supplies a media ticket per connection (also tracking route switches). Because Chromium
  cannot authenticate to SOCKS5 and a forwarded port is a plain local port, on Linux and macOS both
  listeners serve only connections the system attributes to the current OS user (`/proc/net/tcp`
  on Linux, `lsof` on macOS), and a connection whose owner cannot be read is refused. On Windows
  the listeners do not check the owner.

## Access and process ownership are separate

- Tailscale supplies an endpoint for normal pairing; auth remains the environment's responsibility.
- [SSH cleanup](../../packages/ssh/src/tunnel.ts) stops a remote server only if the launcher started
  it; a server discovered already running must survive client disconnect.
- Remote servers outlive client releases. Clients negotiate features via advertised capabilities
  rather than assuming version parity. Process replacement uses the
  [update protocol](./07_server-updates.md).
