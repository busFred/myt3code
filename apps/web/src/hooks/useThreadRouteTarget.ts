import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useParams } from "@tanstack/react-router";
import { createContext, use } from "react";

import {
  resolveThreadRouteRef,
  resolveThreadRouteTarget,
  type ThreadRouteTarget,
} from "../threadRoutes";

/** What another window is on, for a part of the app it shows that asks for the route's thread. */
export const WindowThreadContext = createContext<{
  readonly target: ThreadRouteTarget | null;
} | null>(null);

function useThreadRouteIds() {
  const environmentId = useParams({ strict: false, select: (params) => params.environmentId });
  const threadId = useParams({ strict: false, select: (params) => params.threadId });
  return { environmentId, threadId };
}

export function useThreadRouteTarget(): ThreadRouteTarget | null {
  const { environmentId, threadId } = useThreadRouteIds();
  const draftId = useParams({ strict: false, select: (params) => params.draftId });
  const own = use(WindowThreadContext);
  return own ? own.target : resolveThreadRouteTarget({ environmentId, threadId, draftId });
}

export function useThreadRouteRef(): ScopedThreadRef | null {
  return resolveThreadRouteRef(useThreadRouteIds());
}
