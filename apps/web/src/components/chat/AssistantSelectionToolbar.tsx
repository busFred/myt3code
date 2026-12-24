import { useAtomValue } from "@effect/atom-react";
import {
  ASSISTANT_CITATION_MAX_TEXT_LENGTH,
  MessageId,
  type AssistantCitation,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { MessagesSquareIcon, QuoteIcon, Volume2Icon } from "lucide-react";
import {
  type MouseEvent as ReactMouseEvent,
  use,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { resolveShortcutCommand, type ShortcutMatchContext } from "~/keybindings";
import {
  captureAssistantTextSelection,
  resolveAssistantCitationRange,
  type AssistantCitationSourceAnchor,
} from "~/lib/assistantTextSelection";
import { isEditableFocused } from "~/lib/editableFocus";
import {
  isSelectionRectVisible,
  observeSelectionActions,
  resolveSelectionToolbarMaxWidth,
  resolveSelectionToolbarPosition,
  type SelectionPoint,
} from "~/lib/selectionActions";
import { contextMenuSourceOf } from "~/contextMenuSource";
import { useStableCallback } from "~/hooks/useStableCallback";
import { readLocalApi } from "~/localApi";
import { isElementOfAnyWindow, useOwnerWindow } from "~/lib/ownerWindow";
import { primaryServerKeybindingsAtom } from "~/state/server";
import { Button } from "../ui/button";
import { usePortalContainer } from "../ui/portal-container";
import { BackgroundThreadContext, HiddenThreadContext } from "./backgroundThread";

type Quote = { citation: AssistantCitation; sourceAnchor: AssistantCitationSourceAnchor };

// Keyboard activation reports detail 0. Keep the editor clear of a tapping finger.
function withClickPoint(quote: Quote, event: ReactMouseEvent<HTMLButtonElement>): Quote {
  if (
    event.detail === 0 ||
    ("pointerType" in event.nativeEvent && event.nativeEvent.pointerType === "touch")
  )
    return quote;
  const source = quote.sourceAnchor.source.getBoundingClientRect();
  return {
    ...quote,
    sourceAnchor: {
      ...quote.sourceAnchor,
      clickedAt: { x: event.clientX - source.left, y: event.clientY - source.top },
    },
  };
}

function captureQuote(viewport: HTMLElement, threadRef: ScopedThreadRef): Quote | null {
  const captured = captureAssistantTextSelection(viewport, viewport.ownerDocument.getSelection());
  const messageId = captured?.source.dataset.assistantCitationSource;
  if (!captured || !messageId) return null;
  return {
    sourceAnchor: { source: captured.source, range: captured.range, viewport },
    citation: {
      version: 1,
      ...threadRef,
      messageId: MessageId.make(messageId),
      ...captured.selector,
    },
  };
}

export function AssistantSelectionToolbar({
  viewport,
  isWorking,
  threadRef,
  onCite,
  getShortcutContext,
  onAskInSideChat,
  readFromHere,
  floating = true,
}: {
  viewport: HTMLElement | null;
  isWorking: boolean;
  threadRef: ScopedThreadRef;
  onCite?: (citation: AssistantCitation, sourceAnchor: AssistantCitationSourceAnchor) => boolean;
  getShortcutContext?: ((target?: EventTarget | null) => ShortcutMatchContext) | undefined;
  /** Starts a side chat whose unsent draft cites the selection; false keeps the selection. */
  onAskInSideChat?: (citation: AssistantCitation) => boolean;
  /** Reads a reply aloud from the start of the selection. */
  readFromHere?: {
    readonly canRead: (messageId: MessageId) => boolean;
    readonly read: (messageId: MessageId, node: Node, offset: number) => void;
  };
  /** Shows the actions beside the selection too, and not only in its right-click menu. */
  floating?: boolean;
}) {
  const [selection, setSelection] = useState<
    | (Quote & {
        placement: Pick<
          Parameters<typeof resolveSelectionToolbarPosition>[0],
          "bounds" | "selection" | "anchorLeft" | "release"
        >;
      })
    | null
  >(null);
  const { environmentId, threadId } = threadRef;
  const remembered = useRef<AssistantCitation | null>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const citeButtonRef = useRef<HTMLButtonElement>(null);
  const actionsRef = useRef<ReturnType<typeof observeSelectionActions> | null>(null);
  const backgroundThread = use(BackgroundThreadContext);
  const hiddenThread = use(HiddenThreadContext);
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const gt = useGT();
  const view = useOwnerWindow();
  const portalContainer = usePortalContainer();
  const citeLabel = gt({ context: "verb, button that quotes the selected text" })`Cite`;
  const askLabel = gt`Ask in side chat`;
  const readLabel = gt`Read from here`;
  const dismiss = () => {
    actionsRef.current?.cancel();
    setSelection(null);
  };
  const finish = () => {
    remembered.current = null;
    view.getSelection()?.removeAllRanges();
    dismiss();
  };
  const applyQuote = useStableCallback((action: "cite" | "ask", quote: Quote) => {
    if (hiddenThread || quote.citation.text.length > ASSISTANT_CITATION_MAX_TEXT_LENGTH) return;
    const accepted =
      action === "cite"
        ? onCite?.(quote.citation, quote.sourceAnchor)
        : onAskInSideChat?.(quote.citation);
    if (accepted) finish();
  });

  const openMenu = useEffectEvent((event: MouseEvent | KeyboardEvent) => {
    if (!viewport || hiddenThread || event.defaultPrevented) return;
    const target = isElementOfAnyWindow(event.target) ? event.target : null;
    if (
      target?.closest(
        "a, button, input, textarea, select, [role=button], [contenteditable], img, video, audio",
      )
    )
      return;
    const keyboard = "key" in event || contextMenuSourceOf(event) === "keyboard";
    const live = view.getSelection()?.isCollapsed === false;
    const quote = live ? captureQuote(viewport, threadRef) : null;
    if (live) remembered.current = quote?.citation ?? null;
    const citation = remembered.current;
    const source =
      keyboard && quote
        ? quote.sourceAnchor.source
        : target?.closest<HTMLElement>("[data-assistant-citation-source]");
    if (
      !citation ||
      !source ||
      !viewport.contains(source) ||
      source.dataset.assistantCitationSource !== citation.messageId ||
      source.dataset.assistantCitationThread !== citation.threadId ||
      source.dataset.assistantCitationEnvironment !== citation.environmentId
    )
      return;
    const range = quote?.sourceAnchor.range ?? resolveAssistantCitationRange(source, citation);
    const api = readLocalApi();
    // Beside the bar, the menu offers reading only through the bar.
    const readable = !floating && readFromHere?.canRead(citation.messageId) === true;
    if (!range || !api || (!onCite && !onAskInSideChat && !readable)) return;
    event.preventDefault();
    event.stopPropagation();
    dismiss();
    const disabled = citation.text.length > ASSISTANT_CITATION_MAX_TEXT_LENGTH;
    const position = keyboard ? range.getBoundingClientRect() : null;
    void api.contextMenu
      .show(
        [
          ...(onCite
            ? [{ id: "cite", label: disabled ? gt`Shorten selection` : citeLabel, disabled }]
            : []),
          ...(onAskInSideChat ? [{ id: "ask", label: askLabel, disabled }] : []),
          ...(readable ? [{ id: "read", label: readLabel }] : []),
          { id: "copy", label: gt`Copy`, separatorBefore: true },
          { id: "select-all", label: gt`Select all` },
        ],
        position
          ? { x: position.left, y: position.bottom }
          : "clientX" in event
            ? { x: event.clientX, y: event.clientY }
            : undefined,
        keyboard ? "keyboard" : "mouse",
      )
      .then((action) => {
        if (
          !action ||
          remembered.current !== citation ||
          !viewport.contains(source) ||
          source.dataset.assistantCitationSource !== citation.messageId
        )
          return;
        const current = resolveAssistantCitationRange(source, citation);
        if (!current) return;
        if (action === "cite" || action === "ask") {
          applyQuote(action, { citation, sourceAnchor: { source, range: current, viewport } });
        } else if (action === "read") {
          readFromHere?.read(citation.messageId, current.startContainer, current.startOffset);
          finish();
        } else if (action === "copy") {
          const selection = view.getSelection();
          selection?.removeAllRanges();
          selection?.addRange(current);
          view.document.execCommand("copy");
        } else if (action === "select-all") {
          view.getSelection()?.selectAllChildren(source);
        }
      });
  });
  const handleKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
      if (!event.isComposing) openMenu(event);
      return;
    }
    if (event.isComposing || event.defaultPrevented) return;
    const toolbar = toolbarRef.current;
    if (!toolbar && floating) return;
    const citeButton = citeButtonRef.current;
    const canCite = floating ? citeButton !== null && !citeButton.disabled : onCite !== undefined;
    if (canCite) {
      const context = getShortcutContext?.(event.target) ?? {
        editableFocus: isEditableFocused(event.target),
      };
      if (
        resolveShortcutCommand(event, keybindings, { context }) === "chat.citeSelection" &&
        // Screen readers can select reply text while focus stays in the composer.
        ((floating && !context.editableFocus) ||
          (viewport !== null && captureAssistantTextSelection(viewport, view.getSelection())))
      ) {
        const quote = floating || !viewport ? null : captureQuote(viewport, threadRef);
        event.preventDefault();
        event.stopPropagation();
        if (quote) applyQuote("cite", quote);
        else citeButton?.click();
        return;
      }
    }
    if (
      !toolbar ||
      backgroundThread ||
      toolbar.contains(event.target as Node) ||
      event.key !== "Tab" ||
      event.shiftKey ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey
    ) {
      return;
    }
    const action = toolbar.querySelector<HTMLButtonElement>("button:enabled");
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    action.focus({ preventScroll: true });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the toolbar DOM node and places it beside the selection before paint; its size follows the actions shown
  useLayoutEffect(() => {
    const toolbar = toolbarRef.current;
    if (!toolbar || !selection) return;
    const viewport = { width: view.innerWidth, height: view.innerHeight };
    // Set before measuring: a narrow timeline wraps the actions, which changes the height, and
    // an earlier position near the right edge would wrap them sooner.
    toolbar.style.left = "0px";
    toolbar.style.maxWidth = `${resolveSelectionToolbarMaxWidth({ bounds: selection.placement.bounds, viewport })}px`;
    const position = resolveSelectionToolbarPosition({
      ...selection.placement,
      release: onCite ? (selection.placement.release ?? null) : null,
      size: { width: toolbar.offsetWidth, height: toolbar.offsetHeight },
      viewport,
    });
    toolbar.style.left = `${position.x}px`;
    toolbar.style.top = `${position.y}px`;
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the working row can move the selection without a scroll or selectionchange
  useEffect(() => {
    if (!isWorking && toolbarRef.current) actionsRef.current?.selectionChanged();
  }, [isWorking]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to document selectionchange and keydown to track text selections in the viewport
  useEffect(() => {
    if (!viewport || hiddenThread) return;
    const clear = () => setSelection(null);
    const update = (release: SelectionPoint | null) => {
      const quote = captureQuote(viewport, { environmentId, threadId });
      if (!quote) {
        clear();
        return;
      }
      const captured = quote.sourceAnchor;
      const rect = captured.range.getBoundingClientRect();
      const viewportRect = viewport.getBoundingClientRect();
      if (!isSelectionRectVisible(rect, [viewportRect])) {
        clear();
        return;
      }
      // A selection can cross blocks with different clipping ancestors.
      const common = captured.range.commonAncestorContainer;
      const walker = view.document.createTreeWalker(common, NodeFilter.SHOW_TEXT);
      let node = common.nodeType === Node.TEXT_NODE ? common : walker.nextNode();
      let visible = false;
      for (; node && !visible; node = walker.nextNode()) {
        if (!captured.range.intersectsNode(node)) continue;
        if (node.parentElement && getComputedStyle(node.parentElement).userSelect === "none")
          continue;
        const fragment = view.document.createRange();
        fragment.selectNodeContents(node);
        if (node === captured.range.startContainer) {
          fragment.setStart(node, captured.range.startOffset);
        }
        if (node === captured.range.endContainer) {
          fragment.setEnd(node, captured.range.endOffset);
        }
        if (!fragment.toString().trim()) continue;
        const lines = Array.from(fragment.getClientRects());
        if (!lines.some((line) => isSelectionRectVisible(line, [viewportRect]))) continue;
        const clips: Pick<DOMRect, "left" | "right" | "top" | "bottom">[] = [viewportRect];
        for (
          let element = node.parentElement;
          element && element !== viewport;
          element = element.parentElement
        ) {
          const style = getComputedStyle(element);
          const clipX = style.overflowX !== "visible";
          const clipY = style.overflowY !== "visible";
          if (!clipX && !clipY) continue;
          const bounds = element.getBoundingClientRect();
          const left = bounds.left + element.clientLeft;
          const top = bounds.top + element.clientTop;
          clips.push({
            left: clipX ? left : -Infinity,
            right: clipX ? left + element.clientWidth : Infinity,
            top: clipY ? top : -Infinity,
            bottom: clipY ? top + element.clientHeight : Infinity,
          });
        }
        visible = lines.some((line) => isSelectionRectVisible(line, clips));
      }
      if (!visible) {
        clear();
        return;
      }
      remembered.current = quote.citation;
      setSelection({
        ...quote,
        placement: {
          bounds: viewportRect,
          selection: rect,
          // The message's own edge, so selections without a release point share one column.
          anchorLeft: captured.source.getBoundingClientRect().left,
          release,
        },
      });
    };
    const actions = observeSelectionActions({
      element: viewport,
      getActionElement: () => toolbarRef.current,
      restoreAfterScroll: true,
      immediateMultiClick: true,
      onSelection: update,
      onDismiss: clear,
    });
    actionsRef.current = actions;
    // Cite belongs to whichever visible timeline owns the selection; Tab stays foreground-only.
    view.document.addEventListener("keydown", handleKeyDown, true);
    const selectionChanged = () => {
      // A click can collapse the range. Only a replacement selection invalidates the quote.
      if (view.getSelection()?.isCollapsed === false) remembered.current = null;
      actions.selectionChanged();
    };
    viewport.addEventListener("contextmenu", openMenu);
    view.document.addEventListener("selectionchange", selectionChanged);
    return () => {
      view.document.removeEventListener("keydown", handleKeyDown, true);
      viewport.removeEventListener("contextmenu", openMenu);
      view.document.removeEventListener("selectionchange", selectionChanged);
      // A new prompt remounts the toolbar while the previous answer can stay selected.
      const native = view.getSelection();
      if (
        remembered.current &&
        native &&
        !native.isCollapsed &&
        viewport.contains(native.anchorNode) &&
        viewport.contains(native.focusNode)
      )
        native.removeAllRanges();
      remembered.current = null;
      clear();
      actions.dispose();
      actionsRef.current = null;
    };
  }, [environmentId, hiddenThread, threadId, view, viewport]);

  if (!floating || !selection || hiddenThread) return null;
  const tooLong = selection.citation.text.length > ASSISTANT_CITATION_MAX_TEXT_LENGTH;
  const { messageId } = selection.citation;
  const readable = readFromHere?.canRead(messageId) === true;
  const read = () => {
    const { range } = selection.sourceAnchor;
    readFromHere?.read(messageId, range.startContainer, range.startOffset);
    finish();
  };
  if (!onCite && !onAskInSideChat && !readable) return null;
  return createPortal(
    <div
      ref={toolbarRef}
      role="toolbar"
      aria-label={gt`Selection actions`}
      className="fixed z-50 flex flex-wrap gap-0.5 rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lg"
      onPointerDown={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Escape" && !event.nativeEvent.isComposing) {
          event.preventDefault();
          dismiss();
        }
      }}
    >
      {onCite ? (
        <Button
          ref={citeButtonRef}
          type="button"
          size="sm"
          variant="ghost"
          disabled={tooLong}
          data-assistant-cite-action={tooLong ? "disabled" : "enabled"}
          aria-label={tooLong ? gt`Selection is too long to cite` : gt`Cite selection in composer`}
          onClick={(event) => applyQuote("cite", withClickPoint(selection, event))}
        >
          <QuoteIcon aria-hidden="true" />
          {tooLong ? gt`Shorten selection` : citeLabel}
        </Button>
      ) : null}
      {onAskInSideChat ? (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={tooLong}
          onClick={() => applyQuote("ask", selection)}
        >
          <MessagesSquareIcon aria-hidden="true" />
          {askLabel}
        </Button>
      ) : null}
      {readable ? (
        <Button type="button" size="sm" variant="ghost" onClick={read}>
          <Volume2Icon aria-hidden="true" />
          {readLabel}
        </Button>
      ) : null}
    </div>,
    portalContainer ?? document.body,
  );
}
