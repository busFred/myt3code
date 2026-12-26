import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AgentFilesError } from "@t3tools/contracts/agentFiles";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Schema from "effect/Schema";
import * as Atom from "effect/reactivity/Atom";
import { getMessages } from "gt-react";
import { use } from "react";

import { agentFilesEnvironment } from "~/state/agentFiles";
import { useAtomCommand } from "~/state/use-atom-command";

import { setUnsavedEdits } from "../unsavedEdits";
import {
  type AgentDocument,
  isDirty,
  type OpenDocument,
  reloaded,
  settled,
  withText,
} from "./agentFilesTree.logic";

export type AgentFilesPageId = "agents-skills" | "agents-instructions";

interface TabsState {
  readonly tabs: ReadonlyArray<AgentDocument>;
  readonly current: string | null;
  readonly documents: Readonly<Record<string, OpenDocument>>;
  readonly errors: Readonly<Record<string, string>>;
  readonly saving: ReadonlySet<string>;
  readonly openFolders: ReadonlySet<string>;
}

const EMPTY: TabsState = {
  tabs: [],
  current: null,
  documents: {},
  errors: {},
  saving: new Set(),
  openFolders: new Set(),
};

// React Compiler can't compile computed keys in destructuring inside the hook.
const without = <Value>(
  record: Readonly<Record<string, Value>>,
  name: string,
): Record<string, Value> =>
  Object.fromEntries(Object.entries(record).filter(([key]) => key !== name));

// Kept while the window is open: a sub-screen or another page unmounts the editor, and edits stay.
const tabsAtom = Atom.family((_key: string) =>
  Atom.make(EMPTY).pipe(Atom.keepAlive, Atom.withLabel("agent-file-tabs")),
);

const isAgentFilesError = Schema.is(AgentFilesError);

/** The open tabs of a page for one machine, and what can be done with them. */
export function useAgentFileTabs(page: AgentFilesPageId, environmentId: EnvironmentId) {
  const registry = use(RegistryContext);
  const key = `${page}:${environmentId}`;
  const atom = tabsAtom(key);
  const state = useAtomValue(atom);
  const options = { reportFailure: false };
  const read = useAtomCommand(agentFilesEnvironment.read, options);
  const readAdded = useAtomCommand(agentFilesEnvironment.addedInstructions, options);
  const write = useAtomCommand(agentFilesEnvironment.write, options);

  const update = (change: (state: TabsState) => TabsState) => {
    registry.update(atom, change);
    // Edits outlive the page that shows them, so the question at closing can't belong to it.
    const { documents } = registry.get(atom);
    setUnsavedEdits(key, Object.values(documents).some(isDirty) ? saveAll : null);
  };
  const setDocument = (
    name: string,
    change: (current: OpenDocument | undefined) => OpenDocument | undefined,
  ) =>
    update((now) => {
      const next = change(now.documents[name]);
      return next === undefined ? now : { ...now, documents: { ...now.documents, [name]: next } };
    });
  const setError = (name: string, error: string | null) =>
    update((now) => {
      const errors = without(now.errors, name);
      return { ...now, errors: error === null ? errors : { ...errors, [name]: error } };
    });

  const load = async (document: AgentDocument) => {
    const result =
      document.kind === "file"
        ? await read({ environmentId, input: { path: document.path } })
        : await readAdded({ environmentId, input: { driver: document.driver } });
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        setError(document.key, atomCommandFailureMessage(result, await getMessages()));
      }
      return;
    }
    // Closed while it loaded.
    if (!registry.get(atom).tabs.some((tab) => tab.key === document.key)) return;
    setError(document.key, null);
    const loaded = { exists: true, editable: false, truncated: false, ...result.value };
    setDocument(document.key, (current) => reloaded(current, loaded));
  };

  const open = (document: AgentDocument) => {
    update((now) => ({
      ...now,
      current: document.key,
      tabs: now.tabs.some((tab) => tab.key === document.key) ? now.tabs : [...now.tabs, document],
    }));
    // Read again even when it is open, so a change on disk shows before the next save.
    void load(document);
  };

  const close = (name: string) =>
    update((now) => {
      const index = now.tabs.findIndex((tab) => tab.key === name);
      const tabs = now.tabs.filter((tab) => tab.key !== name);
      return {
        ...now,
        tabs,
        documents: without(now.documents, name),
        errors: without(now.errors, name),
        current:
          now.current === name
            ? (tabs[Math.min(index, tabs.length - 1)]?.key ?? null)
            : now.current,
      };
    });

  /** Closes what showed a deleted file or folder. */
  const closeBelow = (path: string) => {
    for (const { key: name } of registry.get(atom).tabs) {
      if (name === path || name.startsWith(`${path}/`)) close(name);
    }
  };

  /** Whether it was saved. */
  const save = async (document: AgentDocument): Promise<boolean> => {
    const now = registry.get(atom);
    const current = now.documents[document.key];
    if (document.kind !== "file" || !current?.editable || now.saving.has(document.key))
      return false;
    if (current.changedTo !== undefined || !isDirty(current)) return false;
    const saving = (busy: boolean) =>
      update((state) => {
        const next = new Set(state.saving);
        if (busy) next.add(document.key);
        else next.delete(document.key);
        return { ...state, saving: next };
      });
    const { text, saved } = current;
    saving(true);
    setError(document.key, null);
    const result = await write({
      environmentId,
      input: { path: document.path, contents: text, previousContents: saved },
    });
    saving(false);
    if (result._tag === "Success") {
      setDocument(document.key, (latest) => latest && { ...latest, saved: text });
      return true;
    }
    if (isAtomCommandInterrupted(result)) return false;
    const cause = squashAtomCommandFailure(result);
    if (
      isAgentFilesError(cause) &&
      (cause.failure === "changed_on_disk" || cause.failure === "already_exists")
    ) {
      await load(document);
      return false;
    }
    setError(document.key, atomCommandFailureMessage(result, await getMessages()));
    return false;
  };

  const saveAll = async (): Promise<boolean> => {
    const { tabs, documents } = registry.get(atom);
    const changed = tabs.filter(({ key }) => documents[key] && isDirty(documents[key]));
    return (await Promise.all(changed.map(save))).every(Boolean);
  };

  return {
    ...state,
    open,
    close,
    closeBelow,
    save,
    edit: (name: string, text: string) =>
      setDocument(name, (current) => current && withText(current, text)),
    undo: (name: string) =>
      setDocument(
        name,
        (current) =>
          current && { ...current, text: current.saved ?? "", revision: current.revision + 1 },
      ),
    settle: (name: string, keep: "disk" | "mine") =>
      setDocument(name, (current) => current && settled(current, keep)),
    toggleFolder: (name: string) =>
      update((now) => {
        const openFolders = new Set(now.openFolders);
        if (!openFolders.delete(name)) openFolders.add(name);
        return { ...now, openFolders };
      }),
  };
}

export type AgentFileTabs = ReturnType<typeof useAgentFileTabs>;
