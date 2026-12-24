import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { createContext, type ReactNode } from "react";

import type { ThreadSection } from "./threadSections.logic";

/**
 * What the sections under a session read from the sidebar. A context, so a change in one thread
 * renders the sections on screen and not the memoized row of the session above them.
 */
export const ThreadSectionsContext = createContext<{
  readonly sectionsOf: (ownerKey: string) => readonly ThreadSection[];
  readonly renderThread: (thread: EnvironmentThreadShell, parentRowId: string) => ReactNode;
}>({ sectionsOf: () => [], renderThread: () => null });
