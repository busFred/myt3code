import type {
  AgentFileFolder,
  AgentInstructionFiles,
  AgentSkillFiles,
  SkillRepository,
} from "@t3tools/contracts/agentFiles";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { fileBasename } from "@t3tools/shared/path";

/** What a tab shows: a file on the machine, or the text T3 Code adds to an agent's sessions. */
export type AgentDocument =
  | {
      readonly kind: "file";
      readonly key: string;
      readonly name: string;
      /** The agent, when files of several agents share the name. */
      readonly agent?: string;
      readonly path: string;
      readonly linksTo?: string | undefined;
    }
  | {
      readonly kind: "added";
      readonly key: string;
      readonly agent: string;
      readonly driver: ProviderDriverKind;
    };

export type TreeRowNote =
  | { readonly kind: "agents"; readonly agents: ReadonlyArray<string> }
  | { readonly kind: "link"; readonly to?: string | undefined }
  | { readonly kind: "missing" };

/** What deleting a row takes away: a link goes alone, whatever it leads to. */
export interface Removal {
  readonly path: string;
  readonly name: string;
  readonly kind: "skill" | "folder" | "file" | "link";
}

export interface TreeRow {
  readonly key: string;
  readonly depth: number;
  readonly name:
    | { readonly kind: "entry"; readonly text: string }
    | { readonly kind: "added" }
    | { readonly kind: "only-for"; readonly agent: string }
    | { readonly kind: "truncated" };
  readonly location?: string | undefined;
  readonly note?: TreeRowNote | undefined;
  readonly isFolder?: boolean;
  readonly document?: AgentDocument;
  readonly removal?: Removal;
}

export interface TreeSection {
  readonly key: string;
  /** Null for the user's own skills. */
  readonly name: string | null;
  readonly repository?: SkillRepository;
  readonly rows: ReadonlyArray<TreeRow>;
}

const SKILL_FILE = "SKILL.md";
const entryName = (text: string) => ({ kind: "entry" as const, text });

/** Every skill's file is called SKILL.md, so its tab names the skill too. */
export function fileDocument(path: string): AgentDocument {
  const file = fileBasename(path);
  const name =
    file === SKILL_FILE ? `${fileBasename(path.slice(0, -file.length - 1))}/${file}` : file;
  return { kind: "file", key: path, name, path };
}

function folderRows(
  folder: AgentFileFolder,
  name: TreeRow["name"] = entryName(folder.name),
  note?: TreeRowNote,
): ReadonlyArray<TreeRow> {
  return [
    {
      key: folder.path,
      name,
      depth: 0,
      location: folder.location,
      note: folder.linksTo === undefined ? note : { kind: "link", to: folder.linksTo },
      isFolder: folder.linksTo === undefined,
    },
    ...folder.entries.map((entry): TreeRow => {
      const path = `${folder.path}/${entry.path}`;
      const row = {
        key: path,
        name: entryName(fileBasename(entry.path)),
        depth: entry.path.split("/").length,
      };
      if (entry.kind === "folder") return { ...row, isFolder: true };
      if (entry.kind === "link") return { ...row, note: { kind: "link" } };
      return { ...row, document: fileDocument(path) };
    }),
    ...(folder.truncated
      ? [{ key: `${folder.path}/…`, name: { kind: "truncated" as const }, depth: 1 }]
      : []),
  ];
}

function removable(folder: AgentFileFolder, rows: ReadonlyArray<TreeRow>): ReadonlyArray<TreeRow> {
  const links = new Set(
    folder.entries.flatMap((entry) =>
      entry.isLink || entry.kind === "link" ? [`${folder.path}/${entry.path}`] : [],
    ),
  );
  const isLink = folder.isLink === true || folder.linksTo !== undefined;
  return rows.map((row) => {
    const path = row.key;
    if (row.name.kind !== "entry") return row;
    const removal = (kind: Removal["kind"]) => ({
      ...row,
      removal: { path, name: fileBasename(path), kind },
    });
    if (path === folder.path) return removal(isLink ? "link" : "skill");
    // What shows below a link belongs to the folder it leads to.
    if (isLink) return row;
    return removal(links.has(path) ? "link" : row.isFolder ? "folder" : "file");
  });
}

export function skillSections(files: AgentSkillFiles): ReadonlyArray<TreeSection> {
  return [
    ...files.repositories.map((repository) => ({
      key: repository.path,
      name: repository.name,
      repository,
      rows: repository.folders.flatMap((folder) => folderRows(folder)),
    })),
    {
      key: "own",
      name: null,
      rows: files.ownSkills.flatMap((folder) =>
        removable(folder, folderRows(folder, undefined, { kind: "agents", agents: folder.agents })),
      ),
    },
  ];
}

export function instructionSections(files: AgentInstructionFiles): ReadonlyArray<TreeSection> {
  const names = files.agents.flatMap((agent) => agent.files.map((file) => file.name));
  return files.agents.map((agent) => ({
    key: agent.driver,
    name: agent.agent,
    rows: [
      ...agent.files.map((file): TreeRow => {
        const shared = names.filter((name) => name === file.name).length > 1;
        return {
          key: file.path,
          name: entryName(file.name),
          depth: 0,
          location: file.location,
          note: file.exists
            ? file.linksTo === undefined
              ? undefined
              : { kind: "link", to: file.linksTo }
            : { kind: "missing" },
          document: {
            kind: "file",
            key: file.path,
            name: file.name,
            path: file.path,
            linksTo: file.linksTo,
            ...(shared ? { agent: agent.agent } : {}),
          },
        };
      }),
      {
        key: `added:${agent.driver}`,
        name: { kind: "added" },
        depth: 0,
        document: {
          kind: "added",
          key: `added:${agent.driver}`,
          agent: agent.agent,
          driver: agent.driver,
        },
      },
      ...agent.onlyForAgent
        .filter((folder) => folder.entries.length > 0)
        .flatMap((folder) => folderRows(folder, { kind: "only-for", agent: agent.agent })),
    ],
  }));
}

/** The rows whose folders are all open. */
export function visibleRows(
  rows: ReadonlyArray<TreeRow>,
  open: ReadonlySet<string>,
): ReadonlyArray<TreeRow> {
  let hiddenBelow = Number.POSITIVE_INFINITY;
  return rows.filter((row) => {
    if (row.depth > hiddenBelow) return false;
    hiddenBelow = row.isFolder && !open.has(row.key) ? row.depth : Number.POSITIVE_INFINITY;
    return true;
  });
}

export interface OpenDocument {
  /** The text the edit started from; null while there is no file. */
  readonly saved: string | null;
  readonly text: string;
  readonly editable: boolean;
  readonly truncated: boolean;
  /** What another program saved under these edits. */
  readonly changedTo?: string | null;
  /** Counts texts put in from outside, so the editor takes them up. */
  readonly revision: number;
}

export interface LoadedDocument {
  readonly contents: string;
  readonly exists: boolean;
  readonly editable: boolean;
  readonly truncated: boolean;
}

const sameText = (left: string, right: string) =>
  left.replace(/\r\n?/g, "\n") === right.replace(/\r\n?/g, "\n");

export const isDirty = (document: OpenDocument) => document.text !== (document.saved ?? "");

/** The editor uses one line ending throughout; undoing every edit brings back the file's own. */
export function withText(current: OpenDocument, text: string): OpenDocument {
  const saved = current.saved ?? "";
  return { ...current, text: sameText(text, saved) ? saved : text };
}

/** Takes up the file as it is on disk; text of the user's own stays, and the change is offered. */
export function reloaded(current: OpenDocument | undefined, loaded: LoadedDocument): OpenDocument {
  const saved = loaded.exists ? loaded.contents : null;
  const { editable, truncated } = loaded;
  if (current !== undefined && current.saved === saved) {
    const { changedTo: _, ...rest } = current;
    return { ...rest, editable, truncated };
  }
  if (current !== undefined && isDirty(current)) {
    return { ...current, editable, truncated, changedTo: saved };
  }
  return {
    saved,
    text: loaded.contents,
    editable,
    truncated,
    revision: (current?.revision ?? 0) + 1,
  };
}

/** Settles a change on disk: takes it, or keeps the user's text to save over it. */
export function settled(current: OpenDocument, keep: "disk" | "mine"): OpenDocument {
  const { changedTo, ...rest } = current;
  if (changedTo === undefined) return current;
  return keep === "mine"
    ? { ...rest, saved: changedTo }
    : { ...rest, saved: changedTo, text: changedTo ?? "", revision: current.revision + 1 };
}
