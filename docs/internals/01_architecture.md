# Architecture

T3 Code keeps execution in the environment that owns the workspace. Web, desktop, and mobile
clients control it over authenticated RPC. A remote client must never substitute its own filesystem,
provider credentials, or machine state for the environment's. The desktop app bundles a server,
but its renderer follows the same boundary.

## Ownership boundaries

- **Server (`apps/server`).** Owns provider processes, terminals, Git, checkpoints, durable state,
  and project files.
- **Client runtime (`packages/client-runtime`).** Owns shared connection management and domain
  state across web, desktop, and mobile so reconnect and multi-environment behavior do not diverge.
  Clients supply platform services and UI. See [connection runtime](./09_connection-runtime.md) and
  [remote environments](./05_remote.md).
- **Contracts (`packages/contracts`).** The typed wire boundary between independently versioned
  clients and servers. Subscriptions send only the state a client needs. Authentication of a socket
  does not authorize every method on it; see [environment auth](./04_environment-auth.md).
- **Providers (`packages/provider-*`).** Provider-specific protocols and quirks stay behind an
  adapter. Orchestration and clients read capabilities, never provider names. See
  [providers](./03_providers.md).

## Settings ownership

A setting applies everywhere unless a machine or project has its own value. Each server keeps the
dated values in `everywhere`; its other fields hold what applies there, so code and the phone apps
read those. Apps and the user's other servers carry newer values to machines that were off.
[`everywhereSettings.ts`](../../packages/shared/src/everywhereSettings.ts) holds the rules:

- The newest value wins. A project's beats a machine's, a machine's beats everywhere.
- A machine that meets a setting for the first time follows only if it held the common value
  (`base`). Otherwise its value becomes its difference, so an update never changes a machine.
- A write without `everywhere` (phone app, older app, agent, hand edit) is a difference for that
  machine or project.
- [`everywhereSettingLists.ts`](../../packages/shared/src/everywhereSettingLists.ts) sorts every
  setting on purpose. Sign-ins, secrets, network access, folders and hardware stay `here`. An entry
  needs the rights of an ordinary write of its setting and `access:write`, because it reaches other
  machines. Without that right, an ordinary write of a value a project's copies share is refused.
  Sessions without every standard client right see `everywhere` empty.
- A full store never drops an entry for an incoming one: a machine's own difference may be all that
  keeps an everywhere value from applying there. The last eighth is kept for choices made on that copy.
- **Connecting gives an app power over a server, never a server over the app's other machines.** A
  `power` setting leaves an app only if it was chosen there. Apps read and write settings only on
  machines that are the user's own (`isOwnMachine`).
- **A server takes entries only by fetching them**, over its own link, from a machine on its
  `ownMachines` list ([`EverywhereSync.ts`](../../apps/server/src/peer/EverywhereSync.ts)). A link's
  session on the receiving side carries only a name the caller chose, so nothing a linking machine
  sends is kept. It is placed another way: each machine, asked over the other's own link, names the
  session of its link there. Only a link placed so, of a machine on the list, gets an answer or can
  say that something changed, and only a machine with full access here may give `power` values. So a
  pair needs both links and both lists. Both forget the sessions on restart and ask again.
- Shortcuts are entries by operating system and command, `shortcut.linux.terminal.toggle`; null
  follows the preset. Only the server writes `keybindings.json`. `keybindings-everywhere.json` beside
  it holds what both had when they last agreed. Without it, a hand edit could not be told from an
  entry still to be written. Lines of the file this version cannot read are never removed.

## Durable intent and side effects

Orchestration state is decided as events, and persisted projections are the source of truth once
applied. The [orchestrator](../../apps/server/src/orchestration-v2/Orchestrator.ts) serializes
commands and decides events without doing I/O.
[EventSink](../../apps/server/src/orchestration-v2/EventSink.ts) commits events, persisted
projections, command receipts, and outbox effects in one database transaction, then notifies
subscribers.

The [effect worker](../../apps/server/src/orchestration-v2/EffectWorker.ts) runs side effects after
commit and feeds results back as commands. A command acknowledgement therefore means intent
committed, not that provider, checkpoint, or follow-up work finished. Never put external I/O in
command decisions or the database transaction. Effects tied to a lost provider process are retired
on recovery rather than replayed. Effects run in separate worker lanes by kind so a hung provider
call cannot hold up a Stop or cleanup, but one thread's effects still run in order across lanes.

The event log retains only a bounded replay window, so projections cannot be rebuilt from scratch
from the log. Retained events must remain decodable across upgrades: schema changes affect stored
history at startup, not just live RPC traffic.

Projected steps (tool calls, their output, reasoning) are not permanent either. Where the Labs
setting `deleteOldToolCalls` is on,
[step retention](../../apps/server/src/orchestration-v2/StepRetention.ts) deletes them in the
background, without an event: the text a person or a later provider needs is in the messages. A
feature must not depend on an old step or its output, and a reader must not treat a missing one as
an error. Output that has to last belongs in a message, an attachment, or a row flagged
`inline_work_output`. The same pass drops a finished step's execution node, because it repeats the
step's item, so follow a step to its attempt through the item.

## Turn completion and checkpoints

A provider turn ending and follow-up work settling (checkpoints, diffs, PR sync) are separate
milestones. Late finalization must not keep the client showing provider work as active or extend
recorded provider duration.

A run is `completed` when its provider turn ends; the turn-end checkpoint is captured afterwards as
an outbox effect, ordered behind the thread's earlier effects. Until that capture commits, readers treat the missing
checkpoint as pending, and command decisions still see the run as `waiting`, so steers, queued
turns, rollback and restore line up behind the capture.

Checkpoints use hidden Git refs so workspace snapshots never add commits to the user's branch.
Reverting a checkpoint must coordinate workspace state with the provider conversation: if the
provider cannot roll back its conversation, reject the revert before touching the filesystem.

Thread settlement is server-owned. Clients render persisted settlement state rather than deriving it
from local clocks or PR caches.

## Checks of a settled thread

Settling writes nothing to a thread's repeating scheduled tasks. Each read of a task works out from the
thread whether it is held back, and reports it as off with `pausedWhileSettled`
([`ScheduledTaskService`](../../apps/server/src/scheduledTasks/ScheduledTaskService.ts)). So every way
to settle or reopen counts, in any order and past a restart, and going back to a version without this
runs the tasks as before. Traps:

- Write back the stored task, never the reported one, or a held-back check is turned off for good.
- `kept_on_settled_at` names the settling during which someone turned the check on. The next settling
  has another time, so it pauses the check again.
- Two settles pause nothing, marked by `settledKeepingChecks`. A check that finds nothing settles its own
  thread, so it would stop after one run; the inactivity rule would end a weekly check unseen.

## Wakes that share a turn

A turn that starts from the queue takes the subagent results, finished commands and other threads'
messages that wait with it. Each joined wake keeps its own run, cancelled at once, whose
`batchedIntoRunId` names the run that carries it. Read a joined wake's outcome from that run: its own
"cancelled" would deliver the results again. The carrying message (`batchedMessageCount`) is never
rewritten, also when it returns to the queue, because the other wakes exist nowhere else.

Accepted limits:

- Going back to 0.1.17-rev.3 in the middle of a joined turn delivers its results once more: that
  version reads only a joined wake's own "cancelled".
- Phone apps without `heldUntil` show a held message or result as a paused queue. Resuming it there
  only starts it early.

## Questions without a card

A turn that ends with a question no card asks gets one more turn that says so
([`QuestionReminder.ts`](../../apps/server/src/orchestration-v2/QuestionReminder.ts)). Its run is
queued in the write that ends the turn: a reaction to that write would let every client show and
announce the thread as finished first. The reminder is an ordinary server wake, so it shares a turn
with waiting results. It is dropped once the user writes, and recovery starts it instead of holding
it, because nobody would resume it. Its message id marks it, so the answer to it, also after a
restart or in a joined turn, is never reminded again.

## Desktop process isolation

Native modules never load on the Electron main process startup path. Native capabilities that can
crash or stall (such as accessibility or window-capture helpers) run in isolated child processes or
workers with deadlines, never as top-level imports in main.

See the [glossary](./00_glossary.md) for shared terms and the
[development runbook](../operations/00_development.md) for setup and checks.
