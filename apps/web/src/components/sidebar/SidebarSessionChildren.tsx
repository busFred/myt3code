import { useAtomMount, useAtomValue } from "@effect/atom-react";
import {
  parseScopedThreadKey,
  scopeThreadRef,
  scopedThreadKey,
} from "@t3tools/client-runtime/environment";
import { arrayElementsEqual } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import * as Option from "effect/Option";
import { useGT, useMessages } from "gt-react";
import {
  BotIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ListTreeIcon,
  MessageSquareIcon,
} from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { environmentThreadShells, threadFamilies } from "~/state/threads";
import { threadRelationshipStatusLabel } from "../chat/ThreadRelationshipIcon";
import { resolveThreadStatusPill } from "../Sidebar.logic";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import type { SidebarProviderEntry } from "./SidebarThreadRow";
import { deriveSidebarSessionChildren } from "./sidebarSessionChildren.logic";

const sessionChildrenAtom = Atom.make((get) => {
  const next = deriveSidebarSessionChildren(
    get(environmentThreadShells.quietThreadShellsAtom),
    get(environmentThreadShells.delegatedUnderParentAtom),
  );
  const previous = Option.getOrUndefined(get.self<typeof next>());
  for (const [key, children] of next.childrenBySession) {
    const prior = previous?.childrenBySession.get(key);
    if (prior && arrayElementsEqual(prior, children)) next.childrenBySession.set(key, prior);
  }
  return next;
});
const disabledSessionChildrenAtom = Atom.make(null);

export function useSidebarSessionChildren(enabled: boolean) {
  return useAtomValue(enabled ? sessionChildrenAtom : disabledSessionChildrenAtom);
}

export function useSidebarSessionFamily(sessionKey: string | null) {
  const ref = sessionKey === null ? null : parseScopedThreadKey(sessionKey);
  useAtomMount(
    ref === null
      ? disabledSessionChildrenAtom
      : threadFamilies.mountAtom(ref.environmentId, ref.threadId, "sidebar-session"),
  );
}

export type SidebarSessionChildrenProps = {
  sessionKey: string;
  threads: readonly EnvironmentThreadShell[];
  activeChildKey: string | null;
  defaultExpanded: boolean;
  providerEntries: ReadonlyMap<string, ReadonlyMap<string, SidebarProviderEntry>>;
  onNavigate: (ref: ScopedThreadRef) => void;
};

export function SidebarSessionChildren(props: SidebarSessionChildrenProps) {
  const gt = useGT();
  const messages = useMessages();
  const [expanded, setExpanded] = useState(props.defaultExpanded);
  useSidebarSessionFamily(expanded && !props.defaultExpanded ? props.sessionKey : null);
  const Chevron = expanded ? ChevronDownIcon : ChevronRightIcon;
  const disclosureKey = `session-children:${props.sessionKey}`;
  return (
    <div className="ms-9 min-w-0 border-s border-sidebar-border ps-1 text-xs text-sidebar-muted-foreground">
      <button
        type="button"
        aria-expanded={expanded}
        data-sidebar-row={disclosureKey}
        data-sidebar-parent={props.sessionKey}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={() => setExpanded(!expanded)}
        className="flex h-6 w-full cursor-pointer items-center gap-1 rounded-md px-1.5 text-start hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <Chevron aria-hidden className="size-3.5" />
        {gt`Chats (${{ count: props.threads.length }})`}
      </button>
      {expanded ? (
        <ul>
          {props.threads.map((thread) => {
            const ref = scopeThreadRef(thread.environmentId, thread.id);
            const key = scopedThreadKey(ref);
            const active = props.activeChildKey === key;
            const Icon = thread.lineage.workflowStep
              ? ListTreeIcon
              : thread.lineage.sideChat
                ? MessageSquareIcon
                : BotIcon;
            const provider =
              props.providerEntries.get(thread.environmentId)?.get(thread.providerInstanceId)
                ?.displayName ??
              thread.runtime?.providerName ??
              thread.providerInstanceId;
            const pill = resolveThreadStatusPill({ thread });
            const status = pill
              ? messages(pill.label)
              : threadRelationshipStatusLabel(
                  thread.source.activityRunStatus ?? thread.source.status ?? "idle",
                  messages,
                );
            return (
              <li key={key}>
                <button
                  type="button"
                  aria-current={active ? "page" : undefined}
                  data-sidebar-row={key}
                  data-sidebar-parent={disclosureKey}
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={() => props.onNavigate(ref)}
                  className={cn(
                    "flex h-6 w-full cursor-pointer items-center gap-1.5 rounded-md px-2 text-start hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    active && "bg-sidebar-row-selected text-sidebar-foreground",
                  )}
                >
                  <SharedTooltipTrigger render={<span className="shrink-0" />} label={provider}>
                    <Icon aria-hidden className="size-3.5" />
                    <span className="sr-only">{provider}</span>
                  </SharedTooltipTrigger>
                  <span className="min-w-0 flex-1 truncate">{thread.title}</span>
                  <span className={cn("max-w-[33%] truncate", pill?.colorClass)}>{status}</span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
