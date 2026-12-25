import { T, useGT, Var } from "gt-react";
import { ChevronRightIcon, Trash2Icon, XIcon } from "lucide-react";
import {
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
  useState,
} from "react";

import { RightPanelResizeHandle } from "~/components/preview/RightPanelResizeHandle";
import { requestConfirmDialog } from "~/confirmDialog";
import { Button } from "~/components/ui/button";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { Spinner } from "~/components/ui/spinner";
import { isSaveChord } from "~/components/workflows/WorkflowDefinitionEditor.logic";
import { RESIZABLE_WIDTH_PROPERTY, useResizableWidth } from "~/hooks/useResizableWidth";
import { observeResize } from "~/lib/observeResize";
import { cn, isMacPlatform } from "~/lib/utils";
import { readLocalApi } from "~/localApi";

import { AgentFileEditor } from "./AgentFileEditor";
import {
  type AgentDocument,
  isDirty,
  type OpenDocument,
  type Removal,
  type TreeRow,
  type TreeSection,
  visibleRows,
} from "./agentFilesTree.logic";
import type { AgentFileTabs } from "./useAgentFileTabs";

const LIST_WIDTH = 270;
const LIST_MIN_WIDTH = 180;
const LIST_MAX_WIDTH = 560;
const EDITOR_MIN_WIDTH = 320;

/** A machine's skill or instruction files: the tree on the left, open files in tabs on the right. */
export function AgentFilesBrowser({
  sections,
  tabs,
  canWrite,
  onUnlink,
  onRemove,
  onSaved,
  beside,
}: {
  readonly sections: ReadonlyArray<TreeSection>;
  readonly tabs: AgentFileTabs;
  readonly canWrite: boolean;
  readonly onUnlink?: (folder: string) => void;
  readonly onRemove?: (removal: Removal) => void;
  /** `isNew`: the file was missing before. */
  readonly onSaved: (isNew: boolean) => void;
  /** At the other end of the row with Save. */
  readonly beside?: ReactNode;
}) {
  const gt = useGT();
  const { measure: measureBox, ...list } = useListWidth();
  const current = tabs.tabs.find((tab) => tab.key === tabs.current);
  const opened = current === undefined ? undefined : tabs.documents[current.key];
  const saving = current !== undefined && tabs.saving.has(current.key);
  const editable = canWrite && opened?.editable === true;
  const dirty = opened !== undefined && isDirty(opened);
  const save = async () => {
    if (current === undefined || !editable) return;
    const isNew = opened.saved === null;
    if (await tabs.save(current)) onSaved(isNew);
  };
  const close = async (tab: AgentDocument) => {
    const document = tabs.documents[tab.key];
    if (document !== undefined && isDirty(document)) {
      const sure = await (requestConfirmDialog(
        gt`Close without saving? Your changes to this file are lost.`,
        { variant: "destructive" },
      ) ?? Promise.resolve(false));
      if (!sure) return;
    }
    tabs.close(tab.key);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing) return;
    if (!isSaveChord(event, isMacPlatform(navigator.platform))) return;
    event.preventDefault();
    if (!event.repeat) void save();
  };
  return (
    <div onKeyDown={onKeyDown} className="sm:flex sm:flex-1 sm:flex-col">
      <div
        ref={measureBox}
        className="relative mt-2.5 grid grid-cols-1 overflow-hidden rounded-lg border border-border sm:min-h-72 sm:flex-[1_1_0px] sm:grid-cols-[var(--resizable-width)_minmax(0,1fr)] sm:grid-rows-[minmax(0,1fr)]"
        style={{ [RESIZABLE_WIDTH_PROPERTY]: `${list.width}px` } as CSSProperties}
      >
        <nav
          aria-label={gt`Files`}
          className="overflow-auto border-border p-1.5 text-sm leading-4.5 max-sm:max-h-50 max-sm:border-b sm:border-e"
        >
          {sections.map((section) => (
            <TreeSectionRows
              key={section.key}
              section={section}
              tabs={tabs}
              {...(onUnlink === undefined || !canWrite ? {} : { onUnlink })}
              {...(onRemove === undefined || !canWrite ? {} : { onRemove })}
            />
          ))}
        </nav>
        <div className="flex min-h-0 min-w-0 flex-col max-sm:h-100">
          {tabs.tabs.length === 0 ? null : (
            <div className="flex shrink-0 overflow-x-auto border-b border-border bg-muted/50 text-sm">
              {tabs.tabs.map((tab) => {
                const document = tabs.documents[tab.key];
                return (
                  <TabButton
                    key={tab.key}
                    label={<TabLabel document={tab} />}
                    title={tab.kind === "file" ? tab.path : undefined}
                    selected={tab.key === tabs.current}
                    unsaved={document !== undefined && isDirty(document)}
                    onSelect={() => tabs.open(tab)}
                    onClose={() => void close(tab)}
                  />
                );
              })}
            </div>
          )}
          {current === undefined ? (
            <p className="m-auto p-4 text-sm text-muted-foreground">
              <T>Choose a file on the left.</T>
            </p>
          ) : (
            <OpenFile
              key={current.key}
              document={current}
              opened={opened}
              error={tabs.errors[current.key]}
              canWrite={canWrite}
              onChange={(text) => tabs.edit(current.key, text)}
              onSettle={(keep) => tabs.settle(current.key, keep)}
            />
          )}
        </div>
        <RightPanelResizeHandle
          handlers={list.handlers}
          label={gt`Resize file list`}
          className="left-[calc(var(--resizable-width)-1px)] max-sm:hidden"
          tabIndex={0}
          aria-valuenow={list.width}
          aria-valuemin={LIST_MIN_WIDTH}
          aria-valuemax={list.maxWidth}
          onDoubleClick={list.reset}
          onKeyDown={list.onKeyDown}
        />
      </div>
      {/* The row keeps its place so the box does not jump between files. */}
      {canWrite ? (
        <div className="mt-3 flex flex-wrap gap-2 max-sm:empty:hidden sm:min-h-7">
          {editable ? (
            <>
              <Button
                size="sm"
                variant="outline"
                disabled={!dirty || saving}
                onClick={() => current && tabs.undo(current.key)}
              >
                <T>Undo changes</T>
              </Button>
              <Button
                size="sm"
                disabled={!dirty || saving || opened.changedTo !== undefined}
                onClick={() => void save()}
              >
                <T context="verb, save the file">Save</T>
              </Button>
            </>
          ) : null}
          {beside}
        </div>
      ) : null}
    </div>
  );
}

/** The width of the file list, remembered on this computer. */
function useListWidth() {
  const [maxWidth, setMaxWidth] = useState(LIST_MAX_WIDTH);
  const { width, setWidth, handlers } = useResizableWidth({
    storageKey: "t3code.settings.agentFilesListWidth",
    defaultWidth: LIST_WIDTH,
    minWidth: LIST_MIN_WIDTH,
    maxWidth,
    edge: "right",
  });
  const measure = (box: HTMLElement | null) => {
    if (box === null) return;
    const update = () =>
      setMaxWidth(
        Math.max(LIST_MIN_WIDTH, Math.min(LIST_MAX_WIDTH, box.clientWidth - EDITOR_MIN_WIDTH)),
      );
    update();
    return observeResize(box, update);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    let next: number;
    if (event.key === "ArrowLeft") next = width - 16;
    else if (event.key === "ArrowRight") next = width + 16;
    else if (event.key === "Home") next = LIST_MIN_WIDTH;
    else if (event.key === "End") next = maxWidth;
    else return;
    event.preventDefault();
    event.stopPropagation();
    setWidth(next);
  };
  return {
    width,
    maxWidth,
    handlers,
    measure,
    onKeyDown,
    reset: () => setWidth(LIST_WIDTH),
  };
}

function TreeSectionRows({
  section,
  tabs,
  onUnlink,
  onRemove,
}: {
  readonly section: TreeSection;
  readonly tabs: AgentFileTabs;
  readonly onUnlink?: (folder: string) => void;
  readonly onRemove?: (removal: Removal) => void;
}) {
  const { name, repository, rows } = section;
  return (
    <section>
      <h2 className="flex items-baseline gap-2 px-1.25 pt-2 pb-0.5 text-xs text-muted-foreground">
        <span className="min-w-0 flex-1 truncate">
          {name === null ? (
            <T>My own skills</T>
          ) : repository === undefined ? (
            name
          ) : (
            <WithTooltip label={repository.location}>
              <span>
                {repository.agent === undefined ? (
                  <T>
                    <Var>{name}</Var> repo
                  </T>
                ) : (
                  <T>
                    <Var>{name}</Var> repo (<Var>{repository.agent}</Var>)
                  </T>
                )}
              </span>
            </WithTooltip>
          )}
        </span>
        {repository?.linked && onUnlink ? (
          <button
            type="button"
            className="shrink-0 cursor-pointer rounded-sm outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            onClick={() => onUnlink(repository.path)}
          >
            <T context="verb, stop showing a linked repository">Unlink</T>
          </button>
        ) : null}
      </h2>
      {repository === undefined ? null : repository.editable ? (
        repository.codexCopies ? (
          <SectionNote>
            <T>Used by Claude and Codex</T>
          </SectionNote>
        ) : repository.usedFromCopy ? (
          <SectionNote>
            <T>Agents get your changes when the plugin updates.</T>
          </SectionNote>
        ) : null
      ) : (
        <SectionNote>
          <T>Installed copy, read-only. Link your own copy to edit it.</T>
        </SectionNote>
      )}
      {rows.length === 0 ? (
        <SectionNote>
          {repository === undefined ? <T>None yet.</T> : <T>No skills found in this folder.</T>}
        </SectionNote>
      ) : (
        <ul>
          {visibleRows(rows, tabs.openFolders).map((row) => (
            <li key={row.key} className="group/row relative">
              <TreeRowButton row={row} tabs={tabs} {...(onRemove ? { onRemove } : {})} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function SectionNote({ children }: { readonly children: ReactNode }) {
  return <p className="px-1.25 pb-1 text-xs leading-4 text-muted-foreground">{children}</p>;
}

function TreeRowButton({
  row,
  tabs,
  onRemove,
}: {
  readonly row: TreeRow;
  readonly tabs: AgentFileTabs;
  readonly onRemove?: (removal: Removal) => void;
}) {
  const gt = useGT();
  const { document, note } = row;
  const removal = onRemove === undefined ? undefined : row.removal;
  const showMenu = async (event: MouseEvent<HTMLButtonElement>) => {
    const api = readLocalApi();
    if (removal === undefined || api === undefined) return;
    event.preventDefault();
    const clicked = await api.contextMenu.show(
      [{ id: "delete", label: gt({ context: "verb" })`Delete`, destructive: true, icon: "trash" }],
      { x: event.clientX, y: event.clientY },
      "mouse",
    );
    if (clicked === "delete") onRemove?.(removal);
  };
  const open = row.isFolder === true && tabs.openFolders.has(row.key);
  const linkTarget = note?.kind === "link" ? note.to : undefined;
  return (
    <>
      <WithTooltip
        label={linkTarget === undefined ? row.location : `${row.location ?? ""} → ${linkTarget}`}
      >
        <button
          type="button"
          aria-disabled={document === undefined && row.isFolder !== true}
          aria-expanded={row.isFolder === true ? open : undefined}
          aria-current={
            document !== undefined && document.key === tabs.current ? "true" : undefined
          }
          className="flex w-full cursor-pointer items-center gap-1 rounded-sm px-1.25 py-0.75 text-start whitespace-nowrap outline-none hover:bg-foreground/6 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-disabled:cursor-default aria-disabled:text-muted-foreground aria-[current=true]:bg-foreground/12 forced-colors:aria-[current=true]:outline-2 forced-colors:aria-[current=true]:outline-solid forced-colors:aria-[current=true]:-outline-offset-2 pointer-coarse:min-h-11"
          style={{ paddingInlineStart: 5 + row.depth * 13 }}
          onContextMenu={(event) => void showMenu(event)}
          onClick={() => {
            if (document !== undefined) tabs.open(document);
            else if (row.isFolder === true) tabs.toggleFolder(row.key);
          }}
        >
          {row.isFolder === true ? (
            <ChevronRightIcon
              aria-hidden
              className={cn("size-3 shrink-0", open ? "rotate-90" : "rtl:rotate-180")}
            />
          ) : (
            <span className="w-3 shrink-0" />
          )}
          <span className="shrink-0">
            <RowName name={row.name} />
          </span>
          {note === undefined ? null : (
            <span className="min-w-0 truncate ps-1 text-xs text-muted-foreground">
              {note.kind === "agents" ? (
                note.agents.join(", ")
              ) : note.kind === "link" ? (
                <T context="a file system link">link</T>
              ) : (
                <T>none yet</T>
              )}
            </span>
          )}
        </button>
      </WithTooltip>
      {removal === undefined ? null : (
        <button
          type="button"
          aria-label={gt`Delete ${{ name: removal.name }}`}
          className="absolute end-1 top-0.75 flex size-4.5 cursor-pointer items-center justify-center rounded-sm bg-background text-muted-foreground opacity-0 outline-none group-hover/row:opacity-100 hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset pointer-coarse:top-0 pointer-coarse:h-11 pointer-coarse:w-9 pointer-coarse:opacity-100"
          onClick={() => onRemove?.(removal)}
        >
          <Trash2Icon aria-hidden className="size-3" />
        </button>
      )}
    </>
  );
}

function WithTooltip({
  label,
  children,
}: {
  readonly label: string | undefined;
  readonly children: ReactElement;
}) {
  return label === undefined ? children : <SharedTooltipTrigger label={label} render={children} />;
}

function RowName({ name }: { readonly name: TreeRow["name"] }) {
  switch (name.kind) {
    case "entry":
      return name.text;
    case "added":
      return <T>Added by T3 Code</T>;
    case "only-for":
      return (
        <T>
          Only for <Var>{name.agent}</Var>
        </T>
      );
    case "truncated":
      return <T>More files not listed</T>;
  }
}

function TabLabel({ document }: { readonly document: AgentDocument }) {
  if (document.kind === "file") {
    return document.agent === undefined ? document.name : `${document.name} (${document.agent})`;
  }
  return (
    <T>
      Added by T3 Code (<Var>{document.agent}</Var>)
    </T>
  );
}

function TabButton({
  label,
  title,
  selected,
  unsaved,
  onSelect,
  onClose,
}: {
  readonly label: ReactNode;
  readonly title: string | undefined;
  readonly selected: boolean;
  readonly unsaved: boolean;
  readonly onSelect: () => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  return (
    <div
      className={cn(
        "group flex shrink-0 items-center border-e border-border pe-1",
        selected
          ? "border-t-2 border-t-primary bg-background text-foreground forced-colors:outline-2 forced-colors:outline-solid forced-colors:-outline-offset-2"
          : "border-t-2 border-t-transparent text-muted-foreground",
      )}
    >
      <WithTooltip label={title}>
        <button
          type="button"
          aria-pressed={selected}
          className="cursor-pointer py-1.5 ps-2.5 pe-1 whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset pointer-coarse:min-h-11"
          onClick={onSelect}
        >
          {label}
        </button>
      </WithTooltip>
      <button
        type="button"
        aria-label={unsaved ? gt`Close, with unsaved changes` : gt`Close`}
        className="flex size-4.5 cursor-pointer items-center justify-center rounded-sm outline-none hover:bg-foreground/12 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset pointer-coarse:size-8"
        onClick={onClose}
      >
        {unsaved ? (
          <span
            aria-hidden
            className="size-2 rounded-full bg-current group-hover:hidden forced-colors:bg-[Highlight]"
          />
        ) : null}
        <XIcon
          aria-hidden
          className={cn(
            "size-3",
            unsaved
              ? "hidden group-hover:block"
              : selected
                ? ""
                : "opacity-0 group-hover:opacity-100",
          )}
        />
      </button>
    </div>
  );
}

function OpenFile({
  document,
  opened,
  error,
  canWrite,
  onChange,
  onSettle,
}: {
  readonly document: AgentDocument;
  readonly opened: OpenDocument | undefined;
  readonly error: string | undefined;
  readonly canWrite: boolean;
  readonly onChange: (text: string) => void;
  readonly onSettle: (keep: "disk" | "mine") => void;
}) {
  const linksTo = document.kind === "file" ? document.linksTo : undefined;
  return (
    <>
      {error === undefined ? null : (
        <Notice alert>
          <span className="text-destructive-foreground">{error}</span>
        </Notice>
      )}
      {opened === undefined ? (
        error === undefined ? (
          <Spinner className="m-auto size-4" />
        ) : null
      ) : (
        <>
          {opened.changedTo !== undefined ? (
            <Notice alert>
              <span className="min-w-0 flex-1">
                <T>This file changed on disk while you were editing.</T>
              </span>
              <Button size="xs" variant="outline" onClick={() => onSettle("disk")}>
                <T>Load it and drop mine</T>
              </Button>
              <Button size="xs" variant="outline" onClick={() => onSettle("mine")}>
                <T>Keep mine</T>
              </Button>
            </Notice>
          ) : document.kind === "added" ? (
            <Notice>
              <T>
                Read-only. T3 Code adds this by itself. The browser and device parts only come with
                those tools.
              </T>
            </Notice>
          ) : opened.truncated ? (
            <Notice>
              <T>Too large to edit here. This is the first part.</T>
            </Notice>
          ) : !opened.editable ? (
            <Notice>
              <T>Read-only. The plugin manager replaces this copy when it updates.</T>
            </Notice>
          ) : !canWrite ? (
            <Notice>
              <T>Read-only. This sign-in can't change files on this machine.</T>
            </Notice>
          ) : opened.saved === null ? (
            <Notice>
              <T>This file does not exist yet. Saving creates it.</T>
            </Notice>
          ) : linksTo !== undefined ? (
            <Notice>
              <T>
                A link to <Var>{linksTo}</Var>. Other agents may use that file too.
              </T>
            </Notice>
          ) : null}
          <AgentFileEditor
            key={opened.revision}
            name={document.kind === "file" ? document.path : "added.md"}
            text={opened.text}
            editable={canWrite && opened.editable}
            onChange={onChange}
          />
        </>
      )}
    </>
  );
}

function Notice({
  alert = false,
  children,
}: {
  readonly alert?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <div
      role={alert ? "alert" : undefined}
      className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-3 py-1.5 text-xs text-muted-foreground"
    >
      {children}
    </div>
  );
}
