import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentShellStatus } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentThreadState } from "@t3tools/client-runtime/state/threads";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Option from "effect/Option";
import type { DraftId } from "./composerDraftStore";

export type ThreadRouteTarget =
  | {
      kind: "server";
      threadRef: ScopedThreadRef;
    }
  | {
      kind: "draft";
      draftId: DraftId;
    };

type DraftThreadRouteState = {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  promotedTo?: ScopedThreadRef | null;
};

export type ThreadRouteRenderState = "loading" | "ready" | "missing" | "unreachable" | "failed";

export function isThreadRouteSnapshotAuthoritative(
  status: EnvironmentShellStatus | null | undefined,
): boolean {
  return status === "live";
}

export function resolveThreadRouteRenderState(input: {
  bootstrapComplete: boolean;
  serverThreadExists: boolean;
  serverThreadDeleted: boolean;
  unlistedThreadDetail: EnvironmentThreadState;
  draftThreadExists: boolean;
  /** The app has no enabled connection to the thread's environment, so its shell never goes live. */
  environmentUnreachable?: boolean;
}): ThreadRouteRenderState {
  if (input.draftThreadExists || (input.serverThreadExists && !input.serverThreadDeleted)) {
    return "ready";
  }
  // Lists leave some threads out, and only a live list proves one is gone. Until then a saved
  // conversation opens as a listed thread does.
  const saved = Option.getOrUndefined(input.unlistedThreadDetail.data)?.thread;
  if (
    !input.bootstrapComplete &&
    !input.serverThreadExists &&
    input.unlistedThreadDetail.status !== "deleted" &&
    saved?.deletedAt === null &&
    saved.archivedAt === null
  ) {
    return "ready";
  }
  if (input.environmentUnreachable) {
    return "unreachable";
  }
  if (!input.bootstrapComplete) {
    return "loading";
  }
  if (input.serverThreadExists || input.unlistedThreadDetail.status === "deleted") {
    return "missing";
  }
  // Shell membership can lag a new thread; its detail decides.
  const projection = Option.getOrNull(input.unlistedThreadDetail.data);
  if (projection === null) {
    return Option.isSome(input.unlistedThreadDetail.error) ? "failed" : "loading";
  }
  return projection.thread.deletedAt !== null || projection.thread.archivedAt !== null
    ? "missing"
    : "ready";
}

export function buildThreadRouteParams(ref: ScopedThreadRef): {
  environmentId: EnvironmentId;
  threadId: ThreadId;
} {
  return {
    environmentId: ref.environmentId,
    threadId: ref.threadId,
  };
}

/** The router keeps reserved characters encoded in location.pathname. */
export function isThreadRoutePathname(pathname: string, ref: ScopedThreadRef): boolean {
  const parts = pathname.replace(/\/$/, "").split("/");
  if (parts.length !== 3 || parts[0] !== "") return false;
  try {
    return (
      decodeURIComponent(parts[1]!) === ref.environmentId &&
      decodeURIComponent(parts[2]!) === ref.threadId
    );
  } catch {
    return false;
  }
}

export function buildDraftThreadRouteParams(draftId: DraftId): {
  draftId: DraftId;
} {
  return { draftId };
}

export function resolveThreadRouteRef(
  params: Partial<Record<"environmentId" | "threadId", string | undefined>>,
): ScopedThreadRef | null {
  if (!params.environmentId || !params.threadId) {
    return null;
  }

  return scopeThreadRef(params.environmentId as EnvironmentId, params.threadId as ThreadId);
}

export function resolveThreadRouteTarget(
  params: Partial<Record<"environmentId" | "threadId" | "draftId", string | undefined>>,
): ThreadRouteTarget | null {
  if (params.environmentId && params.threadId) {
    return {
      kind: "server",
      threadRef: scopeThreadRef(params.environmentId as EnvironmentId, params.threadId as ThreadId),
    };
  }

  if (!params.draftId) {
    return null;
  }

  return {
    kind: "draft",
    draftId: params.draftId as DraftId,
  };
}

// Another window's router shares the app's location, so the thread it is on comes from its tabs.
const windowThreads = new WeakMap<object, () => ThreadRouteTarget | null>();

export function setRouterThread(router: object, read: () => ThreadRouteTarget | null) {
  windowThreads.set(router, read);
}

/** Whether the router belongs to a window that the URL does not describe. */
export const hasRouterThread = (router: object) => windowThreads.has(router);

/** The thread or draft the window with this router is on. */
export function readRouterThread(router: {
  readonly state: { readonly matches: ReadonlyArray<{ readonly params: object }> };
}): ThreadRouteTarget | null {
  const read = windowThreads.get(router);
  return read ? read() : resolveThreadRouteTarget(router.state.matches.at(-1)?.params ?? {});
}

/**
 * Where the router's window is, for work that takes a moment to tell whether the user went
 * elsewhere since. `ofMain` reads it for the main window, whose place is the URL's.
 */
export function readRouterPlace<TRouter extends object, TPlace>(
  router: TRouter,
  ofMain: (router: TRouter) => TPlace,
): TPlace | string {
  const read = windowThreads.get(router);
  return read ? JSON.stringify(read()) : ofMain(router);
}

export function resolveActiveThreadRouteRef(
  target: ThreadRouteTarget | null,
  draftThread: DraftThreadRouteState | null,
  promotedDraftRedirect: ScopedThreadRef | null = null,
): ScopedThreadRef | null {
  if (target?.kind === "server") {
    return target.threadRef;
  }
  if (target?.kind !== "draft") {
    return null;
  }
  return draftThread?.promotedTo ?? promotedDraftRedirect;
}
