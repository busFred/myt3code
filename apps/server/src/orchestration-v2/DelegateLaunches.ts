import type { RunAttemptId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProviderUsageWindow } from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import {
  type UsageReport,
  usageProbeTime,
  usageReports,
  workspaceUsage,
} from "@t3tools/provider-core/server/usageLimits";
import { exhaustedUsageWindow, windowLimitsModel } from "@t3tools/shared/usageLimits";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import type * as Scope from "effect/Scope";
import { PROVIDER_DISPLAY_NAMES } from "@t3tools/contracts/model";
import * as Equal from "effect/Equal";
import * as Quiescence from "@t3tools/shared/Quiescence";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import type { EffectOutboxError } from "./EffectOutbox.ts";

// A provider accepts a turn before it sends the first retry. Count recent launches
// beyond that receipt, but never hold a permit for the lifetime of a waiting parent.
const OBSERVATION_MS = 30_000;
const MAX_RECOVERY_WINDOW = 24;
const BACKOFF_MS = 2_000;
// A stored reset can be wrong: a proxy names the one of its accounts that ran out. Usage reports
// refresh every 5 minutes, so by the first trial a login that has them has confirmed its limit.
const FIRST_TRIAL_MS = 10 * 60_000;
const MAX_TRIAL_MS = 6 * 60 * 60_000;
// How long a refusal without a reset can hold launches when nothing else ends it.
const UNDATED_HOLD_MS = 24 * 60 * 60_000;

type Pressure =
  | { readonly phase: "healthy" }
  | {
      readonly phase: "probing" | "recovering";
      readonly limit: number;
      readonly nextAt: number;
      readonly blockedUntil: number;
      readonly reducedAt: number;
    };

type FailureItem = Pick<
  Extract<OrchestrationV2TurnItem, { type: "error" }>,
  "id" | "providerThreadId" | "startedAt" | "status" | "retry" | "failure" | "updatedAt"
>;

const pressureCodes = new Set([
  "serverOverloaded",
  "429",
  "api_error_529",
  "overloaded",
  "rate_limit",
  "provider.rate-limit",
]);

type LimitSignal =
  | FailureItem
  | { readonly resetAt: string | null; readonly updatedAt: DateTime.Utc; readonly model: string };

function retryAt(item: LimitSignal, rateLimited: boolean, timedRetries?: Map<string, number>) {
  if ("resetAt" in item) {
    const at = DateTime.toEpochMillis(item.updatedAt);
    return { at, reset: item.resetAt ? Date.parse(item.resetAt) : 0, until: at };
  }
  // A Codex continuation's failed retry row and terminal can have different
  // native turn IDs. The provider thread and retry start survive both.
  const key =
    item.providerThreadId && item.startedAt
      ? `${item.providerThreadId}\0${DateTime.toEpochMillis(item.startedAt)}`
      : item.id;
  if (item.status !== "failed") timedRetries?.delete(key);
  if (item.status !== "failed" && !(item.status === "running" && item.retry)) return;
  const { failure } = item;
  if (
    !rateLimited &&
    failure.class !== "usage_limit" &&
    !pressureCodes.has(failure.code ?? "") &&
    !/\b(?:HTTP(?: status)?[: ]+429|429 Too Many Requests|rate limit exceeded)\b/i.test(
      failure.message,
    )
  )
    return;
  const at = DateTime.toEpochMillis(item.updatedAt);
  const reset = failure.resetAt == null ? 0 : Date.parse(failure.resetAt);
  // A terminal can retain a retry for an unrelated error. Only suppress the
  // fallback if this run already applied the same retry's pressure deadline.
  if (item.retry?.retryDelayMs != null) {
    if (item.status === "running") {
      timedRetries?.set(key, item.retry.attempt);
      return { at, reset, until: at + item.retry.retryDelayMs };
    }
    if (timedRetries?.get(key) === item.retry.attempt) return { at, reset, until: at };
  }
  return { at, reset, until: reset > at ? at : at + BACKOFF_MS };
}

function transition(
  state: Pressure,
  now: number,
  event:
    | { type: "probe" }
    | { type: "limited"; until: number; recent: number }
    | { type: "quota-opened" }
    | { type: "launch" }
    | { type: "success"; launchedAt: number },
): Pressure {
  if (event.type === "probe")
    return state.phase === "healthy"
      ? { phase: "probing", limit: 1, reducedAt: now, blockedUntil: now, nextAt: now }
      : state;
  if (event.type === "limited") {
    const limit = state.phase === "healthy" ? MAX_RECOVERY_WINDOW : state.limit;
    const blockedUntil = state.phase === "healthy" ? 0 : state.blockedUntil;
    const until = Math.max(blockedUntil, event.until);
    const reduce = state.phase === "healthy" || now - state.reducedAt >= OBSERVATION_MS;
    return {
      phase: "recovering",
      // Discount the refused start and reserve a foreground request. Concurrent
      // reports in the same observation window only extend the deadline.
      limit: reduce ? Math.max(1, Math.min(limit - 1, event.recent - 2)) : limit,
      reducedAt: reduce ? now : state.reducedAt,
      blockedUntil: until,
      nextAt: Math.max(until, state.phase === "healthy" ? 0 : state.nextAt),
    };
  }
  if (state.phase === "healthy") return state;
  if (event.type === "quota-opened")
    return state.phase === "probing"
      ? { phase: "healthy" }
      : { ...state, blockedUntil: Math.max(now, state.blockedUntil) };
  if (event.type === "launch")
    return { ...state, nextAt: now + Math.ceil(BACKOFF_MS / state.limit) };
  if (event.launchedAt < state.blockedUntil) return state;
  return state.limit >= MAX_RECOVERY_WINDOW - 1
    ? { phase: "healthy" }
    : { ...state, limit: state.limit + 1 };
}

/** Why a delegated launch has not started. Times are epoch milliseconds. */
export type LaunchWait =
  | {
      readonly kind: "usage_limit";
      readonly provider: string;
      /** The reset the provider gave, if any. */
      readonly until?: number;
      /** When one launch tests a limit that no usage report confirms. */
      readonly nextTryAt?: number;
      /** Set when only this model is limited. */
      readonly model?: string;
    }
  | {
      readonly kind: "rate_limit";
      readonly provider: string;
      readonly nextTryAt?: number;
    };

export interface LaunchSlot {
  readonly release: Effect.Effect<unknown>;
  readonly capacity: number;
  readonly setResendWaiting?: (waiting: boolean) => Effect.Effect<void, EffectOutboxError>;
}

export interface LimitTry {
  readonly answeredAt: number;
  /** For a try that started nothing. */
  readonly giveBack: Effect.Effect<void>;
}

/** What a login last showed. Kept apart from `Account`, which goes once it is idle. */
interface Evidence {
  refusedAt: number;
  answeredAt: number;
  /** The login answered since the last refusal and the last try. */
  fresh: boolean;
  triedAt: number;
  /** A try started and neither an answer nor a refusal followed yet. */
  trying: boolean;
  /** Refused tries in a row. */
  refusedTries: number;
}

interface Job {
  readonly checkout: string | undefined;
  readonly instanceId: ProviderInstanceId;
  readonly model: string | undefined;
  account: Account;
  readonly attemptId: RunAttemptId;
  readonly slot: LaunchSlot;
  readonly parent: ThreadId;
  readonly arrival: number;
  parentTurn: number;
  grantOrder?: number;
  ready: Deferred.Deferred<void>;
  /** The usage limit it last heard of, and the ones it has yet to report. */
  held?: LaunchWait | undefined;
  readonly holds?: Queue.Queue<LaunchWait>;
}
interface QuotaHold {
  readonly model?: string | Pick<ServerProviderUsageWindow, "id" | "modelIds">;
  readonly probeUntil?: number;
  readonly candidateUntil?: number;
  readonly auth: ServerProvider["auth"] | undefined;
  readonly at: number;
  readonly reset: number;
  /** A complete usage report showed this limit, so its reset holds without trials. */
  readonly confirmed?: true;
  /** When one launch may test the limit, how many did, and the last one that does. */
  readonly trial?:
    | { readonly at: number; readonly count: number; readonly attempt?: RunAttemptId }
    | undefined;
}

/** Whether the login refused work. A stored failure only does once a usage report agrees. */
function refuses(hold: QuotaHold) {
  return hold.reset > 0 || hold.candidateUntil === undefined;
}

function endsAt(hold: QuotaHold) {
  return Math.max(
    hold.probeUntil ?? 0,
    hold.reset || (refuses(hold) ? hold.at + UNDATED_HOLD_MS : 0),
  );
}

/** When this hold next lets a launch through: at its end, or for a trial before it. */
function opensAt(hold: QuotaHold | undefined) {
  if (!hold) return 0;
  const end = endsAt(hold);
  if (!refuses(hold) || hold.confirmed || !hold.trial) return end;
  return Math.max(hold.probeUntil ?? 0, Math.min(end, hold.trial.at));
}

const trialDelay = (count: number) => Math.min(MAX_TRIAL_MS, FIRST_TRIAL_MS * 3 ** count);

/**
 * The login refused again. That can move the reset out, but it takes back neither a confirmation
 * nor the next trial, which each trial already moved when it started.
 */
function refusedAgain(previous: QuotaHold | undefined, refusal: QuotaHold): QuotaHold {
  if (!previous || !refuses(previous)) return refusal;
  return {
    ...previous,
    at: Math.max(previous.at, refusal.at),
    auth: refusal.auth ?? previous.auth,
    reset: Math.max(previous.reset, refusal.reset),
  };
}

function covers(key: string, { model: scope }: QuotaHold, model: string) {
  return (
    key === model ||
    (typeof scope === "object" &&
      (scope.modelIds?.includes(model) ?? windowLimitsModel(scope, model)))
  );
}

function loginChanged(previous: ServerProvider["auth"], auth: ServerProvider["auth"]) {
  return (
    auth.status === "authenticated" &&
    ((auth.type && previous.type && auth.type !== previous.type) ||
      auth.endpoint !== previous.endpoint ||
      (auth.email && previous.email && auth.email !== previous.email) ||
      (auth.profileId && previous.profileId && auth.profileId !== previous.profileId) ||
      (auth.workspaceId && previous.workspaceId && auth.workspaceId !== previous.workspaceId))
  );
}

function checkedAt(provider: UsageReport) {
  const probe = provider.partial ? 0 : Date.parse(usageProbeTime(provider, "workspace") ?? "") || 0;
  if (provider.driver === "codex" && provider.auth.workspaceId && provider.usageLimits)
    return probe;
  return Math.max(Date.parse(provider.checkedAt), probe);
}

function updateLogin(account: Account, report: UsageReport) {
  const { auth } = report;
  if (auth.status !== "authenticated") return;
  const at = checkedAt(report);
  const previous = account.login;
  if (previous && at <= previous.at) return;
  const switched = previous && loginChanged(previous.auth, auth);
  if (switched) {
    // Only unaccepted starts still occupy a worker. Accepted attempts are
    // observation samples for the previous login.
    for (const [id, launch] of account.launches) {
      if (launch.acceptedAt !== undefined) account.launches.delete(id);
      else launch.phase = "stale";
    }
    // Startup candidates need a check of the current login, even if the cached login changed.
    if (account.quota?.candidateUntil === undefined) delete account.quota;
    account.modelResets.clear();
    if (account.pressure.phase !== "probing") account.pressure = { phase: "healthy" };
  }
  // A failed allowance probe can still confirm the email but omit the workspace.
  account.login = { auth: switched ? auth : { ...previous?.auth, ...auth }, at };
}

function reconcileQuota(
  hold: QuotaHold,
  reports: readonly UsageReport[],
  now: number,
): QuotaHold | undefined {
  const { model } = hold;
  let next: QuotaHold | undefined = hold;
  let confirmedAt = hold.at;
  for (const provider of reports) {
    const { auth, usageLimits } = provider;
    if (hold.auth && checkedAt(provider) > hold.at && loginChanged(hold.auth, auth)) return;
    if (!usageLimits || Date.parse(usageLimits.checkedAt) <= hold.at) continue;
    // A subscription check cannot confirm a stored limit for an API key.
    if (
      hold.candidateUntil !== undefined &&
      auth.type === "apiKey" &&
      auth.status === "authenticated" &&
      usageLimits.unavailable?.reason === "unsupported"
    )
      return;
    const workspace =
      typeof model !== "string" &&
      provider.driver === "opencode" &&
      usageLimits.credentialFingerprint?.startsWith("workspace:");
    if (!workspace && !usageLimits.windows.length) continue;
    const confirmed =
      !provider.partial &&
      (!usageLimits.unavailable || (workspace && usageLimits.unavailable.reason === "unsupported"));
    const window =
      model === undefined
        ? exhaustedUsageWindow(provider, now, null)
        : usageLimits.windows.find((candidate) =>
            typeof model === "string"
              ? !windowLimitsModel(candidate, null) && windowLimitsModel(candidate, model)
              : candidate.id === model.id,
          );
    // A workspace lists its Go plan and all budgets. A gateway needs an explicit refill.
    if (model !== undefined && !window && !workspace) continue;
    if (confirmed) confirmedAt = Date.parse(usageLimits.checkedAt);
    const reset = Date.parse(window?.resetsAt ?? "");
    if (!window || window.usedPercent < 100 || reset <= now) {
      if (confirmed) next = undefined;
      continue;
    }
    if (!Number.isFinite(reset) || (!confirmed && reset <= (next?.reset ?? 0))) continue;
    const previous: QuotaHold = next ?? hold;
    next = {
      at: confirmedAt,
      auth,
      reset,
      ...(confirmed || previous.confirmed
        ? { confirmed: true as const }
        : { trial: previous.trial }),
      ...(model !== undefined && { model: typeof model === "string" ? model : window }),
    };
  }
  return next;
}

interface Account {
  login?: { auth: ServerProvider["auth"]; at: number };
  quota?: QuotaHold;
  pressure: Pressure;
  readonly modelResets: Map<string, QuotaHold>;
  readonly pending: Set<Job>;
  readonly launches: Map<
    RunAttemptId,
    {
      launchedAt: number;
      acceptedAt?: number;
      phase: "granted" | "starting" | "stale";
      checkout: string | undefined;
    }
  >;
}

// OpenCode routes provider/model names to separate upstream credentials.
// Its Console usage snapshot cannot lift another provider's deadline.
function launchKey(binding: string, model: string | undefined) {
  if (!binding.startsWith("opencode:") || !model?.includes("/")) return binding;
  const upstream = model.slice(0, model.indexOf("/"));
  return upstream === "opencode" ? binding : `${binding}\0${upstream}`;
}

function openCodePools(instanceId: ProviderInstanceId, window: ServerProviderUsageWindow) {
  const models = window.modelIds ?? window.providerIds?.map((id) => `${id}/`) ?? ["opencode-go/"];
  return new Set(models.map((model) => launchKey(`opencode:\0${instanceId}`, model)));
}

function recentLaunches(account: Account) {
  return account.launches
    .values()
    .reduce((n, launch) => (launch.phase === "starting" ? n + 1 : n), 0);
}

function limit(account: Account, now: number, until = now) {
  account.pressure = transition(account.pressure, now, {
    type: "limited",
    until,
    recent: recentLaunches(account),
  });
}

/** The usage limits in the way of a launch of `model` on this account. */
function holdsOn({ quota, modelResets }: Account, model: string | undefined) {
  const holds = quota ? [quota] : [];
  if (model) for (const [key, hold] of modelResets) if (covers(key, hold, model)) holds.push(hold);
  return holds;
}

/** Gives back a trial whose launch never left, so the next one may take it. */
function returnTrial({ quota }: Account, attemptId: RunAttemptId, now: number) {
  if (quota?.trial?.attempt !== attemptId) return quota;
  return { ...quota, trial: { at: now, count: quota.trial.count - 1 } };
}

function nextJob(account: Account, waiting: ReadonlySet<string>, now: number) {
  // Siblings can inherit different rotation positions when two login queues merge.
  const heads = new Map<ThreadId, Job>();
  let retry: Job | undefined;
  for (const job of account.pending) {
    if (job.checkout && waiting.has(job.checkout)) continue;
    if (holdsOn(account, job.model).some((hold) => opensAt(hold) > now)) continue;
    if (job.grantOrder !== undefined) {
      if (job.grantOrder < (retry?.grantOrder ?? Infinity)) retry = job;
      continue;
    }
    const first = heads.get(job.parent);
    if (!first || job.arrival < first.arrival) heads.set(job.parent, job);
  }
  if (retry) return retry;
  let selected: Job | undefined;
  for (const job of heads.values()) {
    if (!selected || job.parentTurn < selected.parentTurn) selected = job;
  }
  return selected;
}

export class DelegateLaunches extends Context.Service<
  DelegateLaunches,
  {
    readonly quotaBlocks: Effect.Effect<readonly [ProviderInstanceId, string | null][]>;
    readonly acquire: (
      instanceId: ProviderInstanceId,
      parent: ThreadId,
      attemptId: RunAttemptId,
      slot: LaunchSlot,
      model?: string,
      checkout?: string,
      /** Runs while a usage limit holds the launch, and once more, without one, when it ends. */
      onHeld?: (wait: LaunchWait | undefined) => Effect.Effect<void>,
    ) => Effect.Effect<
      { valid: Effect.Effect<boolean>; retry: Effect.Effect<void, EffectOutboxError> },
      EffectOutboxError,
      Scope.Scope
    >;
    /** Why this attempt has not launched, or undefined when nothing here holds it. */
    readonly waitingFor: (
      instanceId: ProviderInstanceId,
      attemptId: RunAttemptId,
      model: string,
    ) => Effect.Effect<LaunchWait | undefined>;
    readonly accepted: (attemptId: RunAttemptId) => Effect.Effect<void>;
    readonly observe: (
      instanceId: ProviderInstanceId,
      item: LimitSignal,
      context?: {
        readonly timedRetries: Map<string, number>;
        readonly isUsageLoginCurrent?:
          | ((retryLogin?: ServerProvider["auth"]) => boolean)
          | undefined;
        readonly model?: string;
        readonly rateLimited?: boolean;
        readonly modelCooldown?:
          | {
              model: string;
              resetAt: string | null;
              windowId?: string | undefined;
              accountResetAt?: string | null | undefined;
            }
          | undefined;
      },
    ) => Effect.Effect<void>;
    /**
     * The model answered at `at`, in any run on the login. That ends the login's own limit if it
     * was refused before, and a limit of this model.
     */
    readonly answered: (
      instanceId: ProviderInstanceId,
      answer: {
        readonly model: string;
        readonly at: number;
        readonly isUsageLoginCurrent?: (() => boolean) | undefined;
      },
    ) => Effect.Effect<void>;
    readonly finish: (attemptId: RunAttemptId, succeeded: boolean) => Effect.Effect<void>;
    /** Rises whenever a login takes work after a refusal or a try, so `claimTry` can succeed. */
    readonly answerCount: Effect.Effect<number>;
    /**
     * Allows one start on a login after the limit that stopped a run at `failedAt`. Before the reset
     * each answer allows one: the started run's own answer allows the next. Once the reset has
     * passed it takes no answer. Refused tries in a row space the next one out either way.
     */
    readonly claimTry: (
      instanceId: ProviderInstanceId,
      model: string,
      failedAt: number,
      resetPassed?: boolean,
    ) => Effect.Effect<LimitTry | undefined>;
  }
>()("t3/orchestration-v2/DelegateLaunches") {}

const make = Effect.gen(function* () {
  const instances = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
  const providers = Option.getOrUndefined(
    yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry),
  );
  const accounts = new Map<string, Account>();
  const evidence = new Map<string, Evidence>();
  const evidenceFor = (key: string) => {
    let known = evidence.get(key);
    if (known === undefined) {
      known = {
        refusedAt: 0,
        answeredAt: 0,
        fresh: false,
        triedAt: 0,
        trying: false,
        refusedTries: 0,
      };
      evidence.set(key, known);
    }
    return known;
  };
  let answerCount = 0;
  const knownAccounts = new WeakMap<ProviderInstance, string>();
  const wake = yield* Queue.sliding<void>(1);
  const signal = Queue.offer(wake, undefined).pipe(Effect.asVoid);
  const accountKey = Effect.fn("DelegateLaunches.accountKey")(function* (
    id: ProviderInstanceId,
    cached?: ServerProvider,
  ) {
    const instance = yield* instances.getInstance(id);
    const binding = instance?.auth?.credentialBinding;
    const individual = `instance:\0${id}`;
    if (instance?.driverKind === "opencode") return { key: `opencode:\0${id}`, provider: cached };
    if (!instance || !binding) return { key: individual, provider: cached };
    const shared = `binding:\0${instance.driverKind}\0${binding.owner}\0${instance.usageLimitKey ?? binding.key}`;
    if (binding.owner === "t3")
      return { key: shared, provider: cached ?? (yield* instance.snapshot.getSnapshot) };
    // The driver can confirm a new login before registry enrichment finishes.
    const provider = yield* instance.snapshot.getSnapshot;
    const known = knownAccounts.get(instance);
    let { auth } = provider;
    // A failed probe omits the auth type. Keep the last known override for
    // this instance so a missing API key classification cannot bypass a retry.
    if (auth.status === "unknown" && !auth.type && !auth.endpoint) {
      if (known) return { key: known, provider };
      // Cached auth can route a startup check, but cannot confirm who sent a live retry.
      auth =
        cached?.auth ??
        (providers && (yield* providers.getProviders).find((p) => p.instanceId === id)?.auth) ??
        auth;
    }
    const key =
      !auth.endpoint &&
      auth.type !== "apiKey" &&
      auth.type !== "customEndpoint" &&
      auth.type !== "bedrock" &&
      auth.type !== "vertex" &&
      (auth.status === "unknown" || auth.email || auth.workspaceId || auth.profileId)
        ? shared
        : individual;
    const previous = known && known !== key ? accounts.get(known) : undefined;
    if (previous && !previous.login) {
      // First discovery can move this instance between API key and subscription queues.
      const account = accountFor(key);
      if (previous.quota && (!account.quota || previous.quota.reset > account.quota.reset))
        account.quota = previous.quota;
      if (
        account.pressure.phase === "healthy" ||
        (previous.pressure.phase === "recovering" &&
          previous.pressure.blockedUntil > account.pressure.blockedUntil)
      )
        account.pressure = previous.pressure;
    }
    knownAccounts.set(instance, key);
    return { key, provider };
  });
  const accountFor = (key: string) => {
    const existing = accounts.get(key);
    if (existing) return existing;
    const account: Account = {
      pressure: { phase: "healthy" },
      modelResets: new Map(),
      pending: new Set(),
      launches: new Map(),
    };
    accounts.set(key, account);
    return account;
  };

  // The driver can see a new login before the registry publishes it. Move older
  // waiters before granting a new arrival the checkout under the new login.
  const movePending = (bindingFor: (id: ProviderInstanceId) => string | undefined) => {
    for (const [key, account] of accounts) {
      for (const job of account.pending) {
        const binding = bindingFor(job.instanceId);
        if (!binding) continue;
        const next = launchKey(binding, job.model);
        if (next === key) continue;
        account.pending.delete(job);
        job.account = accountFor(next);
        job.account.pending.add(job);
      }
    }
  };

  const accountSnapshots = Effect.fn("DelegateLaunches.accountSnapshots")(function* (
    snapshots: readonly ServerProvider[],
  ) {
    const sources = new Map<ProviderInstanceId, { key: string; provider: ServerProvider }>();
    for (const snapshot of snapshots) {
      const { key, provider } = yield* accountKey(snapshot.instanceId, snapshot);
      sources.set(snapshot.instanceId, { key, provider: provider ?? snapshot });
    }
    const latest = new Map<string, UsageReport[]>();
    for (const report of sources.values().flatMap(({ provider }) => usageReports(provider))) {
      const { key } = sources.get(report.instanceId)!;
      const { usageLimits } = report;
      if (report.driver === "opencode" && usageLimits) {
        // A Console budget can cover several upstreams, or selected models on each.
        const pools = new Map<string, ServerProviderUsageWindow[]>();
        const go = launchKey(key, "opencode-go/");
        pools.set(go, []);
        const held = new Map<string, QuotaHold>();
        // A workspace switch can remove coverage for an entire upstream.
        for (const [pool, account] of accounts) {
          if (!account.modelResets.size || (pool !== key && !pool.startsWith(`${key}\0`))) continue;
          for (const [id, hold] of account.modelResets) held.set(id, hold);
          // A failed provider listing leaves all-spend budgets without aliases.
          pools.set(
            pool,
            usageLimits.windows.filter(
              (w) => w.providerIds?.length === 0 && account.modelResets.has(w.id),
            ),
          );
        }
        for (const window of usageLimits.windows) {
          const previous = held.get(window.id);
          for (const pool of openCodePools(report.instanceId, window)) {
            // A budget can move to an entirely new set of aliases in one refresh.
            if (
              previous &&
              window.usedPercent >= 100 &&
              !accounts.get(pool)?.modelResets.has(window.id)
            )
              accountFor(pool).modelResets.set(window.id, previous);
            const windows = pools.get(pool) ?? [];
            windows.push(window);
            pools.set(pool, windows);
          }
        }
        for (const [pool, windows] of pools) {
          const source =
            pool === go ? usageLimits : (workspaceUsage.get(usageLimits) ?? usageLimits);
          latest.set(pool, [{ ...report, usageLimits: { ...source, windows } }]);
        }
      } else {
        const reports = latest.get(key);
        if (reports) reports.push(report);
        else latest.set(key, [report]);
      }
    }
    for (const [key, reports] of latest) {
      if (reports.length === 1) continue;
      const login = reports
        .filter((p) => p.auth.status === "authenticated")
        .sort((a, b) => checkedAt(b) - checkedAt(a))[0];
      // Start with the last complete probe. Later ticks can extend the wait
      // but cannot prove that another allowance has refilled.
      const current = reports
        .filter((p) => !login || !loginChanged(p.auth, login.auth))
        .sort((a, b) =>
          (a.usageLimits?.checkedAt ?? "").localeCompare(b.usageLimits?.checkedAt ?? ""),
        );
      const full = current.findLastIndex(
        (p) => p.usageLimits?.windows.length && !p.partial && !p.usageLimits.unavailable,
      );
      latest.set(key, full > 0 ? current.slice(full) : current);
    }
    return { sources, latest };
  });

  const reconcileModels = (
    account: Account,
    reports: readonly UsageReport[],
    now: number,
    since: number,
  ) => {
    const { modelResets } = account;
    for (const [key, hold] of modelResets) {
      since = Math.min(since, hold.at);
      const next = reconcileQuota(hold, reports, now);
      if (next) modelResets.set(key, next);
      else {
        modelResets.delete(key);
        if (account.pending.size) limit(account, now);
      }
    }
    // Startup has the failed instance and deadline but no reliable model.
    // Recover the actual scope from the current login's named allowances.
    for (const provider of reports) {
      const { usageLimits } = provider;
      if (!usageLimits) continue;
      for (const window of usageLimits.windows) {
        if (window.usedPercent < 100 || modelResets.has(window.id)) continue;
        const budget = provider.driver === "opencode" && (window.modelIds || window.providerIds);
        if (!budget && windowLimitsModel(window, null)) continue;
        // Claude can publish a rejected window before the terminal identifies
        // the model. Match both the family and reset before using older evidence.
        if (Date.parse(usageLimits.checkedAt) <= since) {
          if (budget) continue;
          const hold = modelResets
            .values()
            .find(
              (candidate) =>
                typeof candidate.model === "string" &&
                candidate.reset === Date.parse(window.resetsAt ?? "") &&
                windowLimitsModel(window, candidate.model),
            );
          if (hold) modelResets.set(window.id, { ...hold, model: window });
          continue;
        }
        const next = reconcileQuota(
          {
            model: window,
            auth: undefined,
            at: since,
            reset: 0,
          },
          reports,
          now,
        );
        if (!next?.reset) continue;
        if (budget) {
          for (const pool of openCodePools(provider.instanceId, window))
            accountFor(pool).modelResets.set(window.id, next);
        } else modelResets.set(window.id, next);
      }
    }
  };

  // A credit redemption or new sign-in can release a quota hold early. The
  // provider's retry delay remains independent of its quota window.
  if (providers)
    yield* providers.streamChanges.pipe(
      Stream.runForEach((snapshots) =>
        Effect.gen(function* () {
          if (!accounts.size) return;
          const now = yield* Clock.currentTimeMillis;
          const { sources, latest } = yield* accountSnapshots(snapshots);
          movePending((id) => sources.get(id)?.key);
          for (const [key, reports] of latest) {
            const account = accounts.get(key);
            if (!account) continue;
            for (const report of reports) updateLogin(account, report);
            const hold = account.quota;
            reconcileModels(account, reports, now, hold?.at ?? Infinity);
            if (!hold) continue;
            const quota = reconcileQuota(hold, reports, now);
            if (quota === hold) continue;
            if (quota) {
              account.quota = quota;
              if (quota.reset && account.pressure.phase !== "recovering") limit(account, now);
            } else {
              delete account.quota;
              account.pressure = transition(account.pressure, now, { type: "quota-opened" });
            }
          }
          yield* signal;
        }),
      ),
      Effect.forkScoped,
    );

  const usageWait = (
    account: Account,
    model: string | undefined,
    provider: string,
    now: number,
  ): LaunchWait | undefined => {
    let hold: QuotaHold | undefined;
    for (const candidate of holdsOn(account, model))
      if (opensAt(candidate) > Math.max(now, opensAt(hold))) hold = candidate;
    if (!hold || !refuses(hold)) return;
    const opens = opensAt(hold);
    return {
      kind: "usage_limit",
      provider,
      ...(hold.reset > 0 && { until: hold.reset }),
      ...(opens !== hold.reset && { nextTryAt: opens }),
      ...(hold.model !== undefined && model !== undefined && { model }),
    };
  };
  const providerName = Effect.fnUntraced(function* (id: ProviderInstanceId) {
    const snapshot =
      (yield* instances
        .getInstance(id)
        .pipe(Effect.flatMap((instance) => instance?.snapshot.getSnapshot ?? Effect.undefined))) ??
      (providers && (yield* providers.getProviders).find((p) => p.instanceId === id));
    return (
      snapshot?.displayName ?? (snapshot && PROVIDER_DISPLAY_NAMES[snapshot.driver]) ?? String(id)
    );
  });

  let sequence = 0;
  const dispatch = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    let deadline = Infinity;
    // A slow boot stops occupying a shared worker slot after the outbox
    // escape time, but still counts against its own account until acceptance.
    let occupied = 0;
    const starting = new Map<Account, number>();
    // Checkout leases are shared even when a login change moves jobs to another account.
    const waiting = new Set<string>();
    for (const account of accounts.values()) {
      for (const [id, launch] of account.launches) {
        if (launch.checkout) waiting.add(launch.checkout);
        const { launchedAt, acceptedAt } = launch;
        const until = (acceptedAt ?? launchedAt) + OBSERVATION_MS;
        if (until > now) deadline = Math.min(deadline, until);
        if (acceptedAt === undefined) {
          if (until > now) occupied++;
          else if (launch.phase === "granted") continue;
          if (launch.phase === "stale") continue;
          starting.set(account, (starting.get(account) ?? 0) + 1);
        } else if (until <= now) {
          account.launches.delete(id);
          account.pressure = transition(account.pressure, now, { type: "success", launchedAt });
        }
      }
    }
    for (const [key, account] of accounts) {
      const { launches, pending } = account;
      for (const [model, hold] of account.modelResets) {
        if (hold.reset > now) deadline = Math.min(deadline, hold.reset);
        else {
          account.modelResets.delete(model);
          limit(account, now);
        }
      }
      const blockedUntil = opensAt(account.quota);
      if (blockedUntil > now) {
        deadline = Math.min(deadline, blockedUntil);
        continue;
      }
      if (account.quota && refuses(account.quota)) {
        const end = endsAt(account.quota);
        if (end > now) deadline = Math.min(deadline, end);
        else {
          delete account.quota;
          account.pressure = transition(account.pressure, now, { type: "quota-opened" });
        }
      }
      const pressure = account.pressure;
      if (!pending.size) {
        if (
          !recentLaunches(account) &&
          !account.modelResets.size &&
          !(account.quota && refuses(account.quota))
        ) {
          const idleAt = pressure.phase === "healthy" ? now : pressure.blockedUntil + 5 * 60_000;
          if (idleAt > now) deadline = Math.min(deadline, idleAt);
          else {
            account.pressure = { phase: "healthy" };
            if (account.quota?.candidateUntil && account.quota.candidateUntil > now)
              deadline = Math.min(deadline, account.quota.candidateUntil);
            else if (!launches.size) accounts.delete(key);
          }
        }
        continue;
      }
      if (pressure.phase !== "healthy") {
        if (recentLaunches(account) >= pressure.limit) continue;
        // Space checkout grants too. A slow checkout can yield the next opening,
        // but a single opening shouldn't send a whole batch through the lease.
        let nextAt = pressure.nextAt;
        for (const launch of launches.values()) {
          if (launch.phase === "granted")
            nextAt = Math.max(nextAt, launch.launchedAt + Math.ceil(BACKOFF_MS / pressure.limit));
        }
        if (nextAt > now) {
          deadline = Math.min(deadline, nextAt);
          continue;
        }
      }
      const job = nextJob(account, waiting, now);
      if (!job) continue;
      const local = starting.get(account) ?? 0;
      if (occupied >= job.slot.capacity || local >= job.slot.capacity) continue;
      pending.delete(job);
      const { quota } = account;
      if (quota?.trial && refuses(quota) && !quota.confirmed) {
        const count = quota.trial.count + 1;
        const trial = { at: now + trialDelay(count), count, attempt: job.attemptId };
        account.quota = { ...quota, trial };
      }
      if (job.grantOrder === undefined) {
        job.grantOrder = ++sequence;
        // Move siblings behind the other parents. Keep that turn when accounts merge.
        for (const sibling of pending) {
          if (sibling.parent === job.parent) sibling.parentTurn = job.grantOrder;
        }
      }
      accounts.delete(key);
      accounts.set(key, account);
      occupied++;
      starting.set(account, local + 1);
      if (job.checkout) waiting.add(job.checkout);
      launches.set(job.attemptId, { launchedAt: now, phase: "granted", checkout: job.checkout });
      deadline = Math.min(deadline, now + OBSERVATION_MS);
      yield* Deferred.succeed(job.ready, undefined);
    }
    for (const account of accounts.values()) {
      if (!account.quota && !account.modelResets.size) continue;
      for (const job of account.pending) {
        if (!job.holds) continue;
        const wait = usageWait(account, job.model, yield* providerName(job.instanceId), now);
        if (!wait || Equal.equals(wait, job.held)) continue;
        job.held = wait;
        yield* Queue.offer(job.holds, wait);
      }
    }
    if (deadline === Infinity) yield* Queue.take(wake);
    else
      yield* Queue.take(wake).pipe(
        Effect.timeoutOption(Math.min(86_400_000, Math.max(1, deadline - now))),
      );
  });
  yield* dispatch.pipe(Effect.forever, Effect.forkScoped);

  return DelegateLaunches.of({
    quotaBlocks: Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const blocked: [ProviderInstanceId, string | null][] = [];
      for (const { instanceId, driverKind, snapshot } of yield* instances.listInstances) {
        const { key } = yield* accountKey(instanceId);
        const account = accounts.get(key);
        if (driverKind !== "opencode") {
          if (opensAt(account?.quota) > now) {
            blocked.push([instanceId, null]);
            continue;
          }
          if (!account?.modelResets.size) continue;
        }
        // A delegate's run keeps the model name its parent typed, which can be an alias.
        for (const { slug, aliases = [] } of (yield* snapshot.getSnapshot).models)
          for (const model of [slug, ...aliases]) {
            const pool = accounts.get(launchKey(key, model));
            if (pool && holdsOn(pool, model).some((hold) => opensAt(hold) > now))
              blocked.push([instanceId, model]);
          }
      }
      return blocked;
    }),
    acquire: Effect.fn("DelegateLaunches.acquire")(
      function* (instanceId, parent, attemptId, slot, model, checkout, onHeld) {
        const ready = yield* Deferred.make<void>();
        const holds = onHeld && (yield* Queue.sliding<LaunchWait>(1));
        const { key, provider } = yield* accountKey(instanceId);
        const job = yield* Effect.acquireRelease(
          Effect.sync(() => {
            movePending((id) => (id === instanceId ? key : undefined));
            const account = accountFor(launchKey(key, model));
            if (provider) updateLogin(account, provider);
            const queued: Job = {
              parent,
              arrival: ++sequence,
              parentTurn: sequence,
              instanceId,
              model,
              account,
              attemptId,
              slot,
              ready,
              checkout,
              ...(holds && { holds }),
            };
            account.pending.add(queued);
            return queued;
          }),
          (job) =>
            Effect.gen(function* () {
              const { account } = job;
              if (
                !account.pending.delete(job) &&
                account.launches.get(attemptId)?.acceptedAt === undefined
              ) {
                const now = yield* Clock.currentTimeMillis;
                const quota = returnTrial(account, attemptId, now);
                if (account.launches.delete(attemptId) && quota) account.quota = quota;
              }
              yield* signal;
            }),
        );
        const wait = Effect.gen(function* () {
          if (slot.setResendWaiting) yield* slot.setResendWaiting(true);
          yield* slot.release;
          yield* signal;
          if (holds && onHeld) {
            yield* Queue.take(holds).pipe(
              Effect.flatMap((wait) => Effect.uninterruptible(onHeld(wait))),
              Effect.forever,
              Effect.raceFirst(Deferred.await(job.ready)),
            );
            if (job.held) yield* onHeld(undefined);
            job.held = undefined;
          } else yield* Deferred.await(job.ready);
          if (slot.setResendWaiting) yield* slot.setResendWaiting(false);
        }).pipe((yield* Quiescence.Quiescence).waiting);
        yield* wait;
        const retry = Effect.gen(function* () {
          const current = yield* accountKey(instanceId);
          // Transfer the grant back into the queue without a gap for a younger sibling.
          job.account.launches.delete(attemptId);
          const quota = returnTrial(job.account, attemptId, yield* Clock.currentTimeMillis);
          if (quota) job.account.quota = quota;
          movePending((id) => (id === instanceId ? current.key : undefined));
          job.account = accountFor(launchKey(current.key, model));
          job.ready = Deferred.makeUnsafe<void>();
          job.account.pending.add(job);
          yield* wait;
        });
        const valid = Effect.gen(function* () {
          const current = yield* accountKey(instanceId);
          const { account } = job;
          if (accounts.get(launchKey(current.key, model)) !== account) return false;
          if (current.provider) updateLogin(account, current.provider);
          const launch = account.launches.get(attemptId);
          if (
            !launch ||
            launch.phase === "stale" ||
            holdsOn(account, model).some(
              (hold) => refuses(hold) && hold.trial?.attempt !== attemptId,
            )
          )
            return false;
          if (launch.phase === "starting") return true;
          const now = yield* Clock.currentTimeMillis;
          const { pressure } = account;
          if (
            pressure.phase !== "healthy" &&
            (pressure.nextAt > now || recentLaunches(account) >= pressure.limit)
          )
            return false;
          // Checkout waits can outlast their worker reservation. When git releases
          // several waiters, charge capacity in lease order, even for older grants.
          let occupied = 0;
          let local = 0;
          for (const owner of accounts.values()) {
            for (const other of owner.launches.values()) {
              if (other.acceptedAt !== undefined || other.phase === "granted") continue;
              if (other.launchedAt + OBSERVATION_MS > now) occupied++;
              if (owner === account && other.phase === "starting") local++;
            }
          }
          if (occupied >= slot.capacity || local >= slot.capacity) return false;
          launch.launchedAt = now;
          launch.phase = "starting";
          launch.checkout = undefined;
          account.pressure = transition(pressure, now, { type: "launch" });
          yield* signal;
          return true;
        });
        return { valid, retry };
      },
    ),
    waitingFor: Effect.fn("DelegateLaunches.waitingFor")(function* (instanceId, attemptId, model) {
      const { key } = yield* accountKey(instanceId);
      const account = accounts.get(launchKey(key, model));
      if (!account || account.launches.has(attemptId)) return;
      const now = yield* Clock.currentTimeMillis;
      const provider = yield* providerName(instanceId);
      const usage = usageWait(account, model, provider, now);
      if (usage) return usage;
      const { pressure } = account;
      const pending = account.pending.values().some((job) => job.attemptId === attemptId);
      if (!pending || pressure.phase === "healthy") return;
      return {
        // After a restart a stored usage limit is checked again before it counts.
        kind: (account.quota?.candidateUntil ?? 0) > now ? "usage_limit" : "rate_limit",
        provider,
        ...(pressure.nextAt > now && { nextTryAt: pressure.nextAt }),
      };
    }),
    accepted: Effect.fn("DelegateLaunches.accepted")(function* (attemptId) {
      for (const account of accounts.values()) {
        const launch = account.launches.get(attemptId);
        if (!launch || launch.acceptedAt !== undefined) continue;
        if (launch.phase === "stale") account.launches.delete(attemptId);
        else launch.acceptedAt = yield* Clock.currentTimeMillis;
        return yield* signal;
      }
    }),
    observe: Effect.fn("DelegateLaunches.observe")(function* (instanceId, item, context) {
      const timing = retryAt(item, context?.rateLimited === true, context?.timedRetries);
      if (!timing) return;
      const modelCooldown = context?.modelCooldown;
      const { at, until } = timing;
      const reset = modelCooldown
        ? Date.parse(modelCooldown.accountResetAt ?? "") || 0
        : timing.reset;
      const now = yield* Clock.currentTimeMillis;
      const restoring = "resetAt" in item;
      const instance = restoring ? yield* instances.getInstance(instanceId) : undefined;
      // A retry that names no reset is only slow. The provider gives up on a real limit.
      const gaveUp = !restoring && item.status === "failed";
      const checkQuota =
        restoring ||
        reset > now ||
        (gaveUp &&
          (modelCooldown?.accountResetAt === null ||
            (!modelCooldown && item.failure.class === "usage_limit")));
      const snapshots = providers ? yield* providers.getProviders : [];
      const { latest, sources } = yield* accountSnapshots(snapshots);
      const source = sources.get(instanceId) ?? (yield* accountKey(instanceId));
      const key = launchKey(source.key, restoring ? item.model : context?.model);
      const current = latest.get(key);
      const account = accountFor(key);
      for (const report of current ?? []) updateLogin(account, report);
      const auth = account.login?.auth ?? source.provider?.auth;
      const retryLogin = !restoring && item.status === "running" ? auth : undefined;
      const sessionCurrent = context?.isUsageLoginCurrent?.(retryLogin);
      if (sessionCurrent === false) return yield* signal;
      // A running retry from a fresh session can precede its own alias's login report.
      if (
        !restoring &&
        !(sessionCurrent && retryLogin?.email && retryLogin.workspaceId) &&
        source.provider &&
        auth &&
        loginChanged(source.provider.auth, auth)
      )
        return yield* signal;
      if (!checkQuota && !modelCooldown) {
        limit(account, now, until);
        return yield* signal;
      }
      if (checkQuota && !restoring) {
        const known = evidenceFor(key);
        known.refusedAt = Math.max(known.refusedAt, at);
        if (at >= known.answeredAt) known.fresh = false;
        if (known.trying) known.refusedTries++;
        known.trying = false;
      }
      // Claude can report a known account limit alongside an undated model limit.
      if (restoring && !item.resetAt && instance?.driverKind !== "claudeAgent") return;
      // Persisted failures identify an instance, not its current login. After a
      // restart only the current account's own exhausted windows can set a deadline.
      const awaitingProbe =
        restoring && (yield* instance?.snapshot.isAwaitingFirstCheck ?? Effect.succeed(false));
      const hold: QuotaHold = {
        ...(restoring && { candidateUntil: reset }),
        ...(awaitingProbe && { probeUntil: Math.min(reset || Infinity, now + OBSERVATION_MS) }),
        auth: restoring ? undefined : auth,
        at,
        reset: restoring ? 0 : reset,
        ...(!restoring && { trial: { at: now + trialDelay(0), count: 0 } }),
      };
      if (modelCooldown?.resetAt) {
        const { model, resetAt, windowId } = modelCooldown;
        const end = Date.parse(resetAt);
        const id = windowId ?? model;
        if (end > Math.max(now, account.modelResets.get(id)?.reset ?? 0))
          account.modelResets.set(id, { model: windowId ? { id } : model, reset: end, at, auth });
      }
      if (current) reconcileModels(account, current, now, at);
      if (!checkQuota) return yield* signal;
      const previous = account.quota;
      const refusal = restoring ? hold : refusedAgain(previous, hold);
      const quota = current ? reconcileQuota(refusal, current, now) : refusal;
      if (!restoring) {
        if (quota) account.quota = quota;
        else delete account.quota;
      } else if (quota && (!previous || quota.reset > previous.reset)) account.quota = quota;
      else if (quota && previous && !refuses(previous)) {
        account.quota = {
          ...(previous.at > quota.at ? previous : quota),
          candidateUntil: Math.max(previous.candidateUntil ?? 0, reset),
          probeUntil: Math.max(previous.probeUntil ?? 0, quota.probeUntil ?? 0),
        };
      }
      if (!restoring || quota?.reset) limit(account, now, until);
      else if (quota) account.pressure = transition(account.pressure, now, { type: "probe" });
      yield* signal;
    }),
    answered: Effect.fn("DelegateLaunches.answered")(function* (instanceId, answer) {
      if (answer.isUsageLoginCurrent?.() === false) return;
      const { model, at } = answer;
      const { key, provider } = yield* accountKey(instanceId);
      const login = launchKey(key, model);
      const known = evidenceFor(login);
      if (at > known.refusedAt && at >= known.triedAt) {
        known.answeredAt = Math.max(known.answeredAt, at);
        if (known.trying) known.refusedTries = 0;
        known.trying = false;
        if (!known.fresh) answerCount++;
        known.fresh = true;
      }
      const account = accounts.get(login);
      if (!account) return;
      // What the login showed before a new sign-in is gone by the time this answer counts.
      if (provider) updateLogin(account, provider);
      const now = yield* Clock.currentTimeMillis;
      const { quota } = account;
      let recovered = false;
      for (const [id, hold] of account.modelResets) {
        if (at <= hold.at || !covers(id, hold, model)) continue;
        account.modelResets.delete(id);
        if (account.pending.size) limit(account, now);
        recovered = true;
      }
      if (quota && refuses(quota) && at > quota.at) {
        delete account.quota;
        account.pressure = transition(account.pressure, now, { type: "quota-opened" });
        recovered = true;
      }
      if (recovered) yield* signal;
    }),
    answerCount: Effect.sync(() => answerCount),
    claimTry: Effect.fn("DelegateLaunches.claimTry")(function* (
      instanceId,
      model,
      failedAt,
      resetPassed = false,
    ) {
      const { key } = yield* accountKey(instanceId);
      const login = launchKey(key, model);
      const known = evidenceFor(login);
      const account = accounts.get(login);
      const now = yield* Clock.currentTimeMillis;
      if (
        (!resetPassed && (!known.fresh || known.answeredAt <= failedAt)) ||
        (known.refusedTries > 0 && now < known.triedAt + trialDelay(known.refusedTries - 1)) ||
        (account && holdsOn(account, model).some((hold) => refuses(hold) && opensAt(hold) > now))
      )
        return undefined;
      const { answeredAt, fresh, triedAt } = known;
      known.fresh = false;
      known.trying = true;
      known.triedAt = now;
      return {
        answeredAt,
        giveBack: Effect.sync(() => {
          if (!known.trying || known.triedAt !== now) return;
          known.fresh = fresh;
          known.trying = false;
          known.triedAt = triedAt;
        }),
      };
    }),
    finish: Effect.fn("DelegateLaunches.finish")(function* (attemptId, succeeded) {
      const now = yield* Clock.currentTimeMillis;
      for (const account of accounts.values()) {
        const launch = account.launches.get(attemptId);
        if (!launch) continue;
        account.launches.delete(attemptId);
        if (succeeded && launch.phase !== "stale")
          account.pressure = transition(account.pressure, now, {
            type: "success",
            launchedAt: launch.launchedAt,
          });
        break;
      }
      yield* signal;
    }),
  });
});

/** One short line for the thread. It stays in its history, so it must hold afterwards too. */
export function launchWaitLabel(wait: LaunchWait, formatTime: (at: number) => string) {
  const next = wait.nextTryAt === undefined ? "" : ` Next try ${formatTime(wait.nextTryAt)}.`;
  if (wait.kind === "rate_limit") return `${wait.provider} rate limit.${next}`;
  const scope = wait.model === undefined ? wait.provider : `${wait.provider} ${wait.model}`;
  const until = wait.until === undefined ? "" : ` until ${formatTime(wait.until)}`;
  return `${scope} usage limit${until}.${next}`;
}

/** The same for the agent that delegated, with what else would end the wait. */
export function launchWaitReason(wait: LaunchWait) {
  const time = (at: number) => DateTime.formatIso(DateTime.makeUnsafe(at)).replace(/\.\d+Z$/, "Z");
  if (wait.kind === "rate_limit")
    return `Held by a ${wait.provider} rate limit.${wait.nextTryAt === undefined ? "" : ` Next launch at ${time(wait.nextTryAt)}.`}`;
  const scope = wait.model === undefined ? wait.provider : `${wait.provider} ${wait.model}`;
  const until = wait.until === undefined ? "" : ` until ${time(wait.until)}`;
  const answer = `${wait.model === undefined ? "any turn on this login" : "a turn on that model"} gets an answer`;
  return `Held by a ${scope} usage limit${until}. ${wait.nextTryAt === undefined ? "Starts sooner" : `Next try ${time(wait.nextTryAt)}, or sooner`} once ${answer}.`;
}

export const layer = Layer.effect(DelegateLaunches, make);
