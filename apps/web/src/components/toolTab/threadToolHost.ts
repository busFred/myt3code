import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { PreviewAnnotationPayload } from "@t3tools/contracts/ipc";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useId, useLayoutEffect, useSyncExternalStore } from "react";
import { create } from "zustand";

import type { ComposerHandleRef } from "../../composerHandleContext";
import type { ComposerImageAttachment, DraftId } from "../../composerDraftStore";
import type { ShortcutMatchContext } from "../../keybindings";
import { useOwnerWindow } from "../../lib/ownerWindow";
import { useThreadPopoutStore, workingWindow } from "../../threadPopoutStore";

/** What a thread's mounted chat lends to its tool tabs. */
export interface MountedThreadChat {
  /** The window that shows the chat, whose keys it hears. */
  readonly view: Window;
  readonly composerRef: ComposerHandleRef;
  /** The draft the composer edits: a queued message's own draft while one is being edited. */
  readonly draftTarget: ScopedThreadRef | DraftId;
  readonly onAttachFile: ((readFile: () => Promise<File>) => Promise<void>) | undefined;
  readonly onSendAnnotation: (
    annotation: PreviewAnnotationPayload,
    image: ComposerImageAttachment | null,
  ) => void;
  readonly getShortcutContext: () => ShortcutMatchContext;
}

interface PublishedChat {
  readonly id: string;
  readonly chat: MountedThreadChat;
}

interface ThreadToolHostStore {
  /** Several while windows show the same thread, the last mounted one last. */
  readonly chatsByThreadKey: Readonly<Record<string, ReadonlyArray<PublishedChat>>>;
  /** Mounted tool tabs that can do an upkeep of a thread, oldest first. */
  readonly tabIdsByUpkeep: Readonly<Record<string, ReadonlyArray<string>>>;
}

const useThreadToolHostStore = create<ThreadToolHostStore>()(() => ({
  chatsByThreadKey: {},
  tabIdsByUpkeep: {},
}));

function publishChat(threadKey: string, id: string, chat: MountedThreadChat): () => void {
  useThreadToolHostStore.setState((state) => ({
    chatsByThreadKey: {
      ...state.chatsByThreadKey,
      [threadKey]: [...(state.chatsByThreadKey[threadKey] ?? []), { id, chat }],
    },
  }));
  return () => {
    useThreadToolHostStore.setState((state) => {
      const { [threadKey]: chats = [], ...others } = state.chatsByThreadKey;
      const left = chats.filter((entry) => entry.id !== id);
      return { chatsByThreadKey: left.length === 0 ? others : { ...others, [threadKey]: left } };
    });
  };
}

function offerUpkeep(key: string, id: string): () => void {
  useThreadToolHostStore.setState((state) => ({
    tabIdsByUpkeep: {
      ...state.tabIdsByUpkeep,
      [key]: [...(state.tabIdsByUpkeep[key] ?? []), id],
    },
  }));
  return () => {
    useThreadToolHostStore.setState((state) => {
      const { [key]: tabIds = [], ...others } = state.tabIdsByUpkeep;
      const left = tabIds.filter((tabId) => tabId !== id);
      return { tabIdsByUpkeep: left.length === 0 ? others : { ...others, [key]: left } };
    });
  };
}

/** Lends this chat to the thread's tool tabs while it is mounted. */
export function usePublishThreadChat(
  threadRef: ScopedThreadRef | null,
  chat: MountedThreadChat,
): void {
  const id = useId();
  const threadKey = threadRef === null ? null : scopedThreadKey(threadRef);
  const { view, composerRef, draftTarget, onAttachFile, onSendAnnotation, getShortcutContext } =
    chat;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- offers the mounted chat to tool tabs, which render outside it
  useLayoutEffect(() => {
    if (threadKey === null) return;
    return publishChat(threadKey, id, {
      view,
      composerRef,
      draftTarget,
      onAttachFile,
      onSendAnnotation,
      getShortcutContext,
    });
  }, [
    threadKey,
    id,
    view,
    composerRef,
    draftTarget,
    onAttachFile,
    onSendAnnotation,
    getShortcutContext,
  ]);
}

const chatViews = (threadKey: string) =>
  (useThreadToolHostStore.getState().chatsByThreadKey[threadKey] ?? []).map(
    ({ chat }) => chat.view,
  );

/**
 * The window whose chat does what a thread needs once while several windows show it: the one in
 * use, else the main one, else the last mounted. Null while no chat of the thread is mounted.
 */
export function actingChatWindow(threadKey: string): Window | null {
  const views = chatViews(threadKey);
  const inUse = workingWindow();
  if (views.includes(inUse)) return inUse;
  return views.includes(window) ? window : (views.at(-1) ?? null);
}

/** Whether a chat in this window is the one that acts. True for a chat that lends itself to none. */
export function isActingChat(threadKey: string, view: Window): boolean {
  return (actingChatWindow(threadKey) ?? view) === view;
}

/** As `isActingChat`, for what a chat shows. */
export function useIsActingChat(threadKey: string): boolean {
  const view = useOwnerWindow();
  return useSyncExternalStore(subscribeActingChat, () => isActingChat(threadKey, view));
}

function subscribeActingChat(onChange: () => void): () => void {
  const stops = [
    useThreadToolHostStore.subscribe(onChange),
    useThreadPopoutStore.subscribe(onChange),
  ];
  return () => {
    for (const stop of stops) stop();
  };
}

export const isChatMountedElsewhere = (threadKey: string, view: Window): boolean =>
  chatViews(threadKey).some((other) => other !== view);

/** The thread's chat on screen, the one beside the caller when several windows show it. */
export function useMountedThreadChat(threadRef: ScopedThreadRef): MountedThreadChat | null {
  const view = useOwnerWindow();
  return useThreadToolHostStore((state) => {
    const chats = state.chatsByThreadKey[scopedThreadKey(threadRef)] ?? [];
    return (chats.findLast(({ chat }) => chat.view === view) ?? chats.at(-1))?.chat ?? null;
  });
}

/**
 * Whether this tool tab does an upkeep its thread needs once: `thread` drops ended terminals and
 * syncs browser tabs, `files` follows checkpoints for file metadata. A mounted chat does both;
 * without one, the thread's oldest mounted tab that asks does.
 */
export function useOwnsThreadUpkeep(
  threadRef: ScopedThreadRef,
  upkeep: "thread" | "files",
): boolean {
  const id = useId();
  const threadKey = scopedThreadKey(threadRef);
  const key = `${upkeep}:${threadKey}`;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers this mounted tab as a candidate for the thread's upkeep
  useLayoutEffect(() => offerUpkeep(key, id), [key, id]);
  return useThreadToolHostStore(
    (state) =>
      state.chatsByThreadKey[threadKey] === undefined && state.tabIdsByUpkeep[key]?.[0] === id,
  );
}
