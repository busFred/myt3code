import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { resolveStorage, type StateStorage } from "./lib/storage";

export const PANE_STORAGE_KEY = "t3code:chat-panes:v3";
const V2_PANE_STORAGE_KEY = "t3code:chat-panes:v2";
const V1_PANE_STORAGE_KEY = "t3code:chat-panes:v1";

// Older app versions reset a layout holding tabs they don't know, so their entries stay as they are.
export function readSavedPaneLayout(
  storage: StateStorage,
): { version: 1 | 2 | 3; value: string } | null {
  for (const [version, key] of [
    [3, PANE_STORAGE_KEY],
    [2, V2_PANE_STORAGE_KEY],
    [1, V1_PANE_STORAGE_KEY],
  ] as const) {
    const value = storage.getItem(key);
    if (typeof value === "string") return { version, value };
  }
  return null;
}

type DraftOwner =
  | { readonly kind: "draft"; readonly draftId: string }
  | { readonly kind: "server" }
  | { readonly kind: "tool"; readonly threadRef: ScopedThreadRef };

let owners: ReadonlySet<string> | undefined;

export function setPaneDraftOwners(tabs: Iterable<DraftOwner>) {
  const next = new Set<string>();
  for (const tab of tabs) {
    if (tab.kind === "draft") next.add(tab.draftId);
    // A draft's panel is keyed by the thread it will become, which is all a tool tab knows.
    else if (tab.kind === "tool") next.add(scopedThreadKey(tab.threadRef));
  }
  owners = next;
}

// A native window can persist drafts before the pane store loads. Keep drafts referenced by
// the saved layout until the hydrated store takes over, even when their composer is empty.
function savedOwners(): ReadonlySet<string> {
  const tabs: DraftOwner[] = [];
  const storage = resolveStorage(typeof window === "undefined" ? undefined : window.localStorage);
  const saved = readSavedPaneLayout(storage);
  if (saved) {
    try {
      JSON.parse(saved.value, (_, value: unknown) => {
        if (!value || typeof value !== "object" || !("kind" in value)) return value;
        if (value.kind === "draft" && "draftId" in value && typeof value.draftId === "string") {
          tabs.push({ kind: "draft", draftId: value.draftId });
        } else if (value.kind === "tool" && "threadRef" in value) {
          const ref = value.threadRef;
          if (
            ref &&
            typeof ref === "object" &&
            "environmentId" in ref &&
            "threadId" in ref &&
            typeof ref.environmentId === "string" &&
            typeof ref.threadId === "string"
          )
            tabs.push({
              kind: "tool",
              threadRef: scopeThreadRef(
                EnvironmentId.make(ref.environmentId),
                ThreadId.make(ref.threadId),
              ),
            });
        }
        return value;
      });
    } catch {
      tabs.length = 0;
    }
  }
  setPaneDraftOwners(tabs);
  return owners!;
}

/** Whether an open tab is this draft or a tool of it. */
export function isDraftInPanes(draftId: string, threadRef: ScopedThreadRef): boolean {
  const current = owners ?? savedOwners();
  return current.has(draftId) || current.has(scopedThreadKey(threadRef));
}
