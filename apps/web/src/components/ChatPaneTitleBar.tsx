import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { ArrowLeftIcon, ArrowRightIcon, SearchIcon } from "lucide-react";
import { Atom } from "effect/reactivity";
import { createContext } from "react";

import { openCommandPalette } from "../commandPaletteBus";
import { useComposerDraftStore } from "../composerDraftStore";
import { useShownThreadRouteTarget } from "../hooks/useShownThreadRouteTarget";
import { navigateHistory, useCanNavigateHistory } from "../navigationHistory";
import { useProject } from "../state/entities";
import { environmentPresentations } from "../state/presentation";
import { environmentThreadShells } from "../state/threads";
import type { ThreadRouteTarget } from "../threadRoutes";
import { Button } from "./ui/button";
import { SidebarTrigger } from "./ui/sidebar";

export const EMPTY_CHAT_PANE_ATOM = Atom.make(null);

export const ChatPaneTitleBarSlot = createContext<HTMLElement | null>(null);

export const ChatPaneSlots = createContext<{
  rightPanel: HTMLDivElement | null;
  newTab: HTMLDivElement | null;
  row: HTMLDivElement | null;
  chatMinWidth: number;
} | null>(null);

function useCommandBarTitle(target: ThreadRouteTarget | null) {
  const gt = useGT();
  const ref = target?.kind === "server" ? target.threadRef : null;
  const draftId = target?.kind === "draft" ? target.draftId : null;
  const title = useAtomValue(
    ref ? environmentThreadShells.quietThreadShellAtom(ref) : EMPTY_CHAT_PANE_ATOM,
    (shell) => shell?.title,
  );
  const projectId = useAtomValue(
    ref ? environmentThreadShells.quietThreadShellAtom(ref) : EMPTY_CHAT_PANE_ATOM,
    (shell) => shell?.projectId,
  );
  const draft = useComposerDraftStore((store) => (draftId ? store.getDraftSession(draftId) : null));
  const environmentId = ref?.environmentId ?? draft?.environmentId;
  const selectedProjectId = projectId ?? draft?.projectId;
  const project = useProject(
    environmentId && selectedProjectId ? scopeProjectRef(environmentId, selectedProjectId) : null,
  );
  const machine = useAtomValue(
    environmentId ? environmentPresentations.presentationAtom(environmentId) : EMPTY_CHAT_PANE_ATOM,
    (presentation) => presentation?.entry.target.label,
  );
  return {
    title:
      target === null
        ? gt`Search or run a command`
        : (title ?? (target.kind === "draft" ? gt`New thread` : gt`Thread`)),
    context: [project?.title, machine].filter(Boolean).join(" · "),
  };
}

export function ChatPaneTitleBar({
  controlsRef,
}: {
  controlsRef: (node: HTMLDivElement | null) => void;
}) {
  const gt = useGT();
  const router = useRouter();
  const { shownTarget } = useShownThreadRouteTarget();
  const { title, context } = useCommandBarTitle(shownTarget);
  const canGoBack = useCanNavigateHistory("back", router.history);
  const canGoForward = useCanNavigateHistory("forward", router.history);

  return (
    <header
      data-chat-pane-title-bar=""
      className="drag-region z-20 grid h-[calc(var(--workspace-topbar-height)+var(--workspace-controls-top))] shrink-0 grid-cols-[minmax(max-content,1fr)_minmax(0,2fr)_minmax(max-content,1fr)] items-center bg-(--app-chrome-background) pt-(--workspace-controls-top)"
    >
      <div className="flex items-center pl-(--workspace-controls-left)">
        <SidebarTrigger variant="ghost" aria-label={gt`Toggle main sidebar`} />
        <div className="flex [-webkit-app-region:no-drag]">
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={gt`Go back`}
            disabled={!canGoBack}
            onClick={() => navigateHistory("back")}
          >
            <ArrowLeftIcon />
          </Button>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={gt`Go forward`}
            disabled={!canGoForward}
            onClick={() => navigateHistory("forward")}
          >
            <ArrowRightIcon />
          </Button>
        </div>
      </div>
      <div className="mx-auto w-full min-w-0 max-w-[35rem] px-2 [-webkit-app-region:no-drag]">
        <Button
          className="w-full"
          variant="outline"
          size="compact"
          aria-label={gt`Open command palette`}
          onClick={() => openCommandPalette()}
        >
          <SearchIcon />
          <span className="min-w-0 truncate">
            <span className="font-semibold">{title}</span>
            {context ? (
              <span className="font-normal text-muted-foreground"> · {context}</span>
            ) : null}
          </span>
        </Button>
      </div>
      <div ref={controlsRef} className="flex h-full justify-end pr-(--workspace-controls-right)" />
    </header>
  );
}
