import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { AssistantCitation } from "@t3tools/contracts/assistantCitations";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { isMacPlatform } from "@t3tools/shared/keybindings";
import { create } from "zustand";
import type { ThreadPopoutBounds } from "@t3tools/contracts/ipc";
import type { ComponentType } from "react";
import { isElectron } from "./env";
import { readAppliedThemeCss, subscribeThemeCss } from "./themeCss";
import { trackPenPresses } from "./lib/pressPointer";
import { forgetTypedText } from "./typedText";
import { addAppWindow, removeAppWindow } from "./lib/appWindows";

interface PopoutWindow {
  /** The thread's key, or a pane window's `panes:<id>`. */
  readonly key: string;
  /** The window's name, which is how the desktop app finds it. */
  readonly name: string;
  readonly window: Window;
  /** Where React draws the window's content. */
  readonly chat: HTMLElement;
  /** Where its menus, popovers, tooltips and dialogs mount. */
  readonly popups: HTMLElement;
  readonly stopMirroringStyles: () => void;
}

/** What a window with the tab groups of the editor layout shows. */
export interface PoppedOutPanes {
  /** Its id in `chatPaneStore`, which owns its groups. */
  readonly id: number;
  readonly View: ComponentType<{
    readonly windowId: number;
    /** Whether the native window may show what it holds. */
    readonly named: boolean;
  }>;
  /** Whether the window has the thread's chat in a tab, or in a tab the user can see. */
  readonly holdsChat: (threadRef: ScopedThreadRef, shown?: boolean) => boolean;
  /** A workspace's own window. Its chats are at home there, not moved out of another window. */
  readonly isHome: boolean;
  /** Hears the native window close, however that came about. */
  readonly onClosed: () => void;
}

/** What the window shows, which is loaded before the store lists the window. */
type PopoutContent =
  | {
      readonly threadRef: ScopedThreadRef;
      readonly ChatView: typeof import("./components/ChatView").default;
      readonly panes: null;
    }
  | { readonly threadRef: null; readonly ChatView: null; readonly panes: PoppedOutPanes };

export type WindowPopout = PopoutWindow & PopoutContent;
export type ThreadPopout = Extract<WindowPopout, { readonly panes: null }>;
export type PanePopout = Extract<WindowPopout, { readonly threadRef: null }>;

/**
 * The windows beside the main one, each an empty document this page draws into. Desktop only: a
 * browser freezes the frames and timers of a covered page, and with it the windows it draws.
 */
export const useThreadPopoutStore = create<{
  readonly popouts: ReadonlyArray<WindowPopout>;
  /**
   * The quote each thread outside the main window last went to, by thread key. The main window keeps a quote in its URL;
   * a pop-out must leave that URL alone.
   */
  readonly citations: Readonly<Record<string, ThreadPopoutCitation>>;
  /** The pop-out the user last worked in, by its key; null when that is the main window. */
  readonly workingKey: string | null;
  /** The thread each window with tab groups is on, by the window's key. */
  readonly paneThreads: Readonly<Record<string, ScopedThreadRef | null>>;
}>(() => ({ popouts: [], citations: {}, workingKey: null, paneThreads: {} }));

export interface ThreadPopoutCitation {
  readonly citation: AssistantCitation;
  /** Changes on every click, so the same quote can be revealed again. */
  readonly activation: string;
}

export const threadPopoutsSupported = isElectron;

// `window.open` reuses a window that has the same name, and a closing window keeps its name for a
// moment. A fresh name for each pop-out always makes a new window.
let openedPopouts = 0;

function findThreadPopout(threadRef: ScopedThreadRef): ThreadPopout | undefined {
  const key = scopedThreadKey(threadRef);
  return useThreadPopoutStore
    .getState()
    .popouts.find(
      (popout): popout is ThreadPopout => popout.threadRef !== null && popout.key === key,
    );
}

/** Every pop-out that has the thread's chat: its own window, or those with its tab. */
function chatPopouts(threadRef: ScopedThreadRef, shown = false): WindowPopout[] {
  const own = findThreadPopout(threadRef);
  if (own) return [own];
  return useThreadPopoutStore
    .getState()
    .popouts.filter((popout) => popout.panes?.holdsChat(threadRef, shown) === true);
}

let mainHoldsChat: PoppedOutPanes["holdsChat"] = () => false;
/** Tells what the main window's tabs hold, while its layout has tabs. Returns the stop. */
export function setMainHoldsChat(holdsChat: PoppedOutPanes["holdsChat"]): () => void {
  mainHoldsChat = holdsChat;
  return () => {
    if (mainHoldsChat === holdsChat) mainHoldsChat = () => false;
  };
}

/**
 * The pop-out to use for the thread's chat. A chat can be open in the main window and in several
 * workspaces: the window in use comes first, then the main one, for which this is undefined, then
 * the one used last.
 */
function findChatPopout(threadRef: ScopedThreadRef): WindowPopout | undefined {
  const popouts = chatPopouts(threadRef);
  const { workingKey } = useThreadPopoutStore.getState();
  const inUse = popouts.find((popout) => popout.key === workingKey);
  if (inUse || popouts.length === 0) return inUse;
  if (mainHoldsChat(threadRef)) return undefined;
  const rank = ({ key }: WindowPopout) => usedWindows.indexOf(key) + 1 || Infinity;
  return popouts.toSorted((a, b) => rank(a) - rank(b))[0];
}

const PANE_WINDOW_KEY = "panes:";
export const paneWindowKey = (windowId: number) => `${PANE_WINDOW_KEY}${String(windowId)}`;

export function findPanePopout(windowId: number): PanePopout | undefined {
  const key = paneWindowKey(windowId);
  return useThreadPopoutStore
    .getState()
    .popouts.find((popout): popout is PanePopout => popout.panes !== null && popout.key === key);
}

/** The native window of a pane window, or this one for the main window's id, 0. */
export function paneWindowView(windowId: number): Window | undefined {
  return windowId === 0 ? window : findPanePopout(windowId)?.window;
}

/** The pane window a native window shows; 0 is the main window. */
export const paneWindowIdOf = (view: Window): number =>
  useThreadPopoutStore.getState().popouts.find((popout) => popout.window === view)?.panes?.id ?? 0;

/** The pane window the user last worked in; 0 is the main window. */
export function paneWindowInUse(): number {
  const { popouts, workingKey } = useThreadPopoutStore.getState();
  return popouts.find((popout) => popout.key === workingKey)?.panes?.id ?? 0;
}

/** Brings a pane window forward with the keyboard, unless the user is in it already. */
export function revealPaneWindow(windowId: number, force = false): void {
  if (!force && paneWindowInUse() === windowId) return;
  if (windowId === 0) void window.desktopBridge?.revealWindow();
  else {
    const popout = findPanePopout(windowId);
    if (popout) revealPopout(popout);
  }
}

// The keys of the windows by last use, newest first; null is the main window.
let usedWindows: ReadonlyArray<string | null> = [null];

/** The main window and the pane windows, last used first. */
export function paneViewsByUse(): Window[] {
  const { popouts } = useThreadPopoutStore.getState();
  const views = [
    { key: null, view: window },
    ...popouts
      .filter(({ panes }) => panes)
      .map((popout) => ({ key: popout.key, view: popout.window })),
  ];
  // A window the user has not worked in yet comes last.
  const rank = (key: string | null) => usedWindows.indexOf(key) + 1 || Infinity;
  return views.toSorted((a, b) => rank(a.key) - rank(b.key)).map(({ view }) => view);
}

function noteWindowUse(key: string | null) {
  usedWindows = [key, ...usedWindows.filter((entry) => entry !== key)];
  if (useThreadPopoutStore.getState().workingKey !== key)
    useThreadPopoutStore.setState({ workingKey: key });
}

/** The thread the window in use is on, when that window has tab groups and is not the main one. */
export function useWorkingPaneThread(): ScopedThreadRef | null | undefined {
  return useThreadPopoutStore((state) =>
    state.workingKey === null ? undefined : state.paneThreads[state.workingKey],
  );
}

/**
 * Notes a window as the one in use when it takes the focus, and when the user presses or types in
 * it: a page can miss the focus event, and a stale window here sends the next action to it.
 */
function trackWindowUse(view: Window, key: () => string | null | undefined): void {
  const onUse = () => {
    const used = key();
    if (used !== undefined && useThreadPopoutStore.getState().workingKey !== used)
      noteWindowUse(used);
  };
  // Not captured, so an element that takes the focus in a window behind does not count.
  view.addEventListener("focus", onUse);
  for (const type of ["pointerdown", "keydown"]) view.addEventListener(type, onUse, true);
}

export function useThreadPopout(threadRef: ScopedThreadRef | null): WindowPopout | undefined {
  const key = threadRef === null ? null : scopedThreadKey(threadRef);
  return useThreadPopoutStore((state) => state.popouts.find((popout) => popout.key === key));
}

/**
 * The pop-out the user is working in, if it is not the main window. The app's dialogs and toasts
 * are hosted once, in the main window's tree; they draw in this window so the user sees them.
 */
export function useWorkingThreadPopout(): WindowPopout | undefined {
  return useThreadPopoutStore((state) =>
    state.popouts.find((popout) => popout.key === state.workingKey),
  );
}

/** As `useWorkingThreadPopout`, the window itself. */
export function workingWindow(): Window {
  const { popouts, workingKey } = useThreadPopoutStore.getState();
  return popouts.find((popout) => popout.key === workingKey)?.window ?? globalThis.window;
}

let watchingMainWindowFocus = false;
function watchMainWindowFocus(): void {
  if (watchingMainWindowFocus) return;
  watchingMainWindowFocus = true;
  trackWindowUse(window, () => null);
}

export function isThreadPoppedOut(threadRef: ScopedThreadRef): boolean {
  return findThreadPopout(threadRef) !== undefined;
}

/** The window to use for the thread's chat, when that is not the main one. */
export function threadPopoutWindow(threadRef: ScopedThreadRef): Window | undefined {
  return findChatPopout(threadRef)?.window;
}

/** Whether any window beside the main one has the thread's chat. */
export function isChatInAnyPopout(threadRef: ScopedThreadRef): boolean {
  return chatPopouts(threadRef).length > 0;
}

/** Whether the thread's chat was moved out of its usual window, so its menu offers the way back. */
export function isChatMovedOut(threadRef: ScopedThreadRef): boolean {
  const popout = findChatPopout(threadRef);
  return popout !== undefined && popout.panes?.isHome !== true;
}

/** Whether only windows beside the main one have the thread's chat, so that one does not show it. */
export function isChatInOtherPaneWindow(threadRef: ScopedThreadRef): boolean {
  return (
    !mainHoldsChat(threadRef) && chatPopouts(threadRef).some((popout) => popout.panes !== null)
  );
}

/** Whether the user is looking at the thread outside the main window. */
export function isThreadPopoutFocused(threadRef: ScopedThreadRef): boolean {
  return chatPopouts(threadRef, true).some((popout) => popout.window.document.hasFocus());
}

/** Shows a quote of the thread in its own window. */
export function showThreadPopoutCitation(
  threadRef: ScopedThreadRef,
  citation: ThreadPopoutCitation,
): void {
  useThreadPopoutStore.setState((state) => ({
    citations: { ...state.citations, [scopedThreadKey(threadRef)]: citation },
  }));
}

/** The pop-out that has the keyboard, if one does. */
export function focusedThreadPopout(): WindowPopout | undefined {
  return useThreadPopoutStore
    .getState()
    .popouts.find((popout) => popout.window.document.hasFocus());
}

/**
 * The clipboard of the window the user is working in. A document can write to the clipboard only
 * while it has focus, and a click in a pop-out leaves this page's document without it.
 */
export function focusedClipboard(): Clipboard {
  return (focusedThreadPopout()?.window.navigator ?? navigator).clipboard;
}

/**
 * Raises the thread's window, and says whether it has one. A page cannot raise an Electron window
 * by itself.
 */
export function revealThreadPopout(threadRef: ScopedThreadRef): boolean {
  const popout = findThreadPopout(threadRef);
  if (popout) revealPopout(popout);
  return popout !== undefined;
}

function revealPopout(popout: WindowPopout): void {
  void window.desktopBridge?.revealThreadPopout(popout.name);
}

interface WindowControlsOverlay extends EventTarget {
  readonly visible: boolean;
}

function windowControlsOverlayOf(view: Window | null): WindowControlsOverlay | undefined {
  const navigator: (Navigator & { windowControlsOverlay?: WindowControlsOverlay }) | undefined =
    view?.navigator;
  return navigator?.windowControlsOverlay;
}

/**
 * Copies this page's styles and root attributes into `child`, and keeps them current. The `wco`
 * class is the child's own: each window reports whether its native buttons cover its page.
 */
function mirrorDocumentStyles(child: Document): () => void {
  const copies = new Map<Node, Node>();
  const overlay = windowControlsOverlayOf(child.defaultView);
  const syncHead = () => {
    const sources = document.head.querySelectorAll('style, link[rel="stylesheet"]');
    const live = new Set<Node>(sources);
    for (const [source, copy] of copies) {
      if (live.has(source)) continue;
      copy.parentNode?.removeChild(copy);
      copies.delete(source);
    }
    for (const source of sources) {
      const previous = copies.get(source);
      if (previous?.textContent === source.textContent) continue;
      const copy = child.importNode(source, true);
      if (previous) previous.parentNode?.replaceChild(copy, previous);
      else child.head.appendChild(copy);
      copies.set(source, copy);
    }
  };
  const syncRoot = () => {
    const source = document.documentElement;
    for (const name of child.documentElement.getAttributeNames()) {
      if (!source.hasAttribute(name)) child.documentElement.removeAttribute(name);
    }
    for (const name of source.getAttributeNames()) {
      child.documentElement.setAttribute(name, source.getAttribute(name) ?? "");
    }
    child.documentElement.classList.toggle("wco", overlay?.visible === true);
  };
  syncHead();
  syncRoot();
  // A theme's own CSS is a constructed sheet, which only the document that made it can use.
  const view = child.defaultView;
  const themeCopy = view ? new view.CSSStyleSheet() : null;
  const syncThemeCss = () => themeCopy?.replaceSync(readAppliedThemeCss());
  if (themeCopy) child.adoptedStyleSheets = [themeCopy];
  syncThemeCss();
  const stopThemeCss = subscribeThemeCss(syncThemeCss);
  const headObserver = new MutationObserver(syncHead);
  headObserver.observe(document.head, { childList: true, subtree: true, characterData: true });
  const rootObserver = new MutationObserver(syncRoot);
  rootObserver.observe(document.documentElement, { attributes: true });
  overlay?.addEventListener("geometrychange", syncRoot);
  return () => {
    headObserver.disconnect();
    rootObserver.disconnect();
    overlay?.removeEventListener("geometrychange", syncRoot);
    stopThemeCss();
  };
}

/**
 * Marks the pop-out's body in full screen, and while macOS draws its window buttons over the page,
 * which it does except there. A new pop-out starts windowed unless it opens from a full screen window;
 * then the desktop app sends its state once at creation. The root's attributes are this page's,
 * which `mirrorDocumentStyles` copies over.
 */
function trackWindowButtons(child: Document, name: string): () => void {
  const mac = isMacPlatform(navigator.platform);
  child.body.toggleAttribute("data-popout-window-buttons", mac);
  const onChange = window.desktopBridge?.onWindowFullscreenStateChange;
  if (typeof onChange !== "function") return () => {};
  return onChange((fullscreen) => {
    child.body.toggleAttribute("data-popout-window-buttons", mac && !fullscreen);
    child.body.toggleAttribute("data-window-fullscreen", fullscreen);
  }, name);
}

/**
 * A node made by another window's document is not an instance of this page's `Element`, which
 * breaks `instanceof` checks across the app and its libraries. React, and libraries that portal
 * into a node of their own, make nodes with the document they draw in. The pop-out's document
 * makes them with this page's document instead, and adopts them when they are inserted.
 */
function makeNodesWithThisDocument(child: Document): void {
  Object.defineProperties(child, {
    createElement: { value: document.createElement.bind(document) },
    createElementNS: { value: document.createElementNS.bind(document) },
    createTextNode: { value: document.createTextNode.bind(document) },
    createComment: { value: document.createComment.bind(document) },
    createDocumentFragment: { value: document.createDocumentFragment.bind(document) },
  });
}

function createPopoutContainer(child: Document): HTMLElement {
  const container = document.createElement("div");
  child.body.appendChild(container);
  return container;
}

/**
 * The packaged app loads its styles from files. A chat drawn before they arrive is measured
 * unstyled, and the timeline keeps the widest width it has measured.
 */
function stylesLoaded(child: Document): Promise<unknown> {
  const pending = [
    ...child.head.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]'),
  ].filter((link) => link.sheet === null);
  return Promise.all(
    pending.map(
      (link) =>
        new Promise((resolve) => {
          link.addEventListener("load", resolve, { once: true });
          link.addEventListener("error", resolve, { once: true });
        }),
    ),
  );
}

// One entry for each open that is still waiting, by its window's key: how to call it off.
const opening = new Map<string, () => void>();

/**
 * Opens the thread in its own window, or raises the one it already has. False when the window
 * could not be made; a request that another one overtakes is not a failure. `popOutThread`
 * reports a failure to the user.
 */
export function openThreadPopout(
  threadRef: ScopedThreadRef,
  // The caller imports the chat. The EPUB preview page bundles this store too, and an import()
  // here makes Rolldown move the main page's modules into extra eagerly loaded chunks.
  loadChat: () => Promise<typeof import("./components/threadPopoutChat")>,
): Promise<boolean> {
  return openPopout(scopedThreadKey(threadRef), async () => {
    const { ChatView, ensurePierreIconSprite } = await loadChat();
    return { content: { threadRef, ChatView, panes: null }, ensurePierreIconSprite };
  });
}

/** As `openThreadPopout`, for a window of tab groups. */
export function openPanePopout(
  panes: PoppedOutPanes,
  ensurePierreIconSprite: (doc: Document) => void,
  bounds: ThreadPopoutBounds | null,
): Promise<boolean> {
  const content = { threadRef: null, ChatView: null, panes };
  return openPopout(
    paneWindowKey(panes.id),
    () => Promise.resolve({ content, ensurePierreIconSprite }),
    bounds ?? undefined,
  );
}

async function openPopout(
  key: string,
  load: () => Promise<{
    readonly content: PopoutContent;
    readonly ensurePierreIconSprite: (doc: Document) => void;
  }>,
  bounds?: ThreadPopoutBounds,
): Promise<boolean> {
  const open = useThreadPopoutStore.getState().popouts.find((popout) => popout.key === key);
  if (open) {
    revealPopout(open);
    return true;
  }
  // A second request for the same thread can arrive while the first one waits.
  if (opening.has(key)) return true;
  let cancelled = false;
  // The window and its style mirror until the store lists them. An open that stops before then
  // closes both.
  let pending: { readonly window: Window; readonly stopMirroringStyles: () => void } | null = null;
  const cancel = () => {
    cancelled = true;
    // The next open of the same window must not wait for this one.
    if (opening.get(key) === cancel) opening.delete(key);
    pending?.window.close();
  };
  opening.set(key, cancel);
  try {
    openedPopouts += 1;
    const name = `t3-thread-popout:${openedPopouts}`;
    await window.desktopBridge?.allowThreadPopout(name, bounds);
    if (cancelled) return true;
    const child = window.open("about:blank", name, "popup");
    if (child === null) return false;
    makeNodesWithThisDocument(child.document);
    trackPenPresses(child.document);
    const stopMirroringDocument = mirrorDocumentStyles(child.document);
    const stopTrackingWindowButtons = trackWindowButtons(child.document, name);
    const stopMirroringStyles = () => {
      stopMirroringDocument();
      stopTrackingWindowButtons();
    };
    pending = { window: child, stopMirroringStyles };
    // A window closed while it gets ready never reports its styles as loaded.
    const closed = new Promise<"closed">((resolve) => {
      child.addEventListener("pagehide", () => resolve("closed"), { once: true });
    });
    // The chat loads here, with the first pop-out, so pages without one do not download it. It
    // must not load under Suspense instead: React holds a suspended tree back for a moment before
    // it shows it, and the composer's editor is destroyed when its first render is not shown at
    // once.
    const ready = await Promise.race([Promise.all([load(), stylesLoaded(child.document)]), closed]);
    if (ready === "closed" || cancelled || child.closed) return true;
    // The chat's file icons point at a sprite, which they find only in their own document.
    ready[0].ensurePierreIconSprite(child.document);
    const popout: WindowPopout = {
      key,
      name,
      window: child,
      chat: createPopoutContainer(child.document),
      popups: createPopoutContainer(child.document),
      stopMirroringStyles,
      ...ready[0].content,
    };
    const current = () =>
      useThreadPopoutStore.getState().popouts.find((entry) => entry.name === name);
    // The user closing the window returns what it shows to the main window.
    child.addEventListener("pagehide", () => {
      const closing = current();
      closePopout(closing);
      closing?.panes?.onClosed();
    });
    watchMainWindowFocus();
    trackWindowUse(child, () => (current() ? key : undefined));
    addAppWindow(child);
    useThreadPopoutStore.setState((state) => ({ popouts: [...state.popouts, popout] }));
    // A new window opens in front, but the user can leave it while the chat loads.
    if (child.document.hasFocus()) noteWindowUse(key);
    pending = null;
    return true;
  } finally {
    // Also when the chat fails to load, which `popOutThread` reports.
    pending?.stopMirroringStyles();
    pending?.window.close();
    if (opening.get(key) === cancel) opening.delete(key);
  }
}

/** Closes every pop-out. Nothing draws into them once the part of the app that does is gone. */
export function closeAllThreadPopouts(): void {
  for (const cancel of opening.values()) cancel();
  for (const popout of useThreadPopoutStore.getState().popouts) closePopout(popout);
}

/** Closes the windows of tab groups, also those still opening. */
export function closePanePopouts(): void {
  for (const [key, cancel] of opening) if (key.startsWith(PANE_WINDOW_KEY)) cancel();
  for (const popout of useThreadPopoutStore.getState().popouts)
    if (popout.panes) closePopout(popout);
  useThreadPopoutStore.setState({ citations: {} });
}

/** Closes the thread's window, which returns the thread to the main window. */
export function closeThreadPopout(threadRef: ScopedThreadRef): void {
  closePopout(findThreadPopout(threadRef));
}

export function closePopout(popout: WindowPopout | undefined): void {
  if (!popout) return;
  useThreadPopoutStore.setState((state) => {
    const { [popout.key]: _citation, ...citations } = state.citations;
    return {
      popouts: state.popouts.filter((entry) => entry !== popout),
      citations,
      workingKey: state.workingKey === popout.key ? null : state.workingKey,
    };
  });
  usedWindows = usedWindows.filter((key) => key !== popout.key);
  removeAppWindow(popout.window);
  forgetTypedText(popout.window.document);
  popout.stopMirroringStyles();
  popout.window.close();
}
