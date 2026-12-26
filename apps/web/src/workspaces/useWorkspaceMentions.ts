import { useAtomValue } from "@effect/atom-react";
import type { ComposerThreadItem } from "@t3tools/client-runtime/composerThreadItems";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import {
  type EnvironmentId,
  EnvironmentId as EnvironmentIdSchema,
} from "@t3tools/contracts/baseSchemas";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useGT } from "gt-react";
import { useState } from "react";

import type { ComposerCommandItem } from "../components/chat/ComposerCommandMenu";
import { basenameOfPath } from "../pierre-icons";
import { projectEnvironment } from "../state/projects";
import { useDebouncedValue } from "../state/queries";
import { useWorkspace } from "./data";
import { joinedPath } from "./joinedPath";
import { workspaceMembership, workspaceThreads } from "./members";
import { useMentionsElsewhere } from "./useMentionsElsewhere";
import { useWorkspaceWindow } from "./windows";

const FILES_PER_PROJECT = 5;
/** Each search makes the server index that project, so looking everywhere has an end. */
const MOST_PROJECTS = 20;
const SEARCH_DELAY_MS = 120;

const Search = Schema.fromJsonString(
  Schema.Struct({
    environmentId: EnvironmentIdSchema,
    query: Schema.String,
    folders: Schema.Array(Schema.String),
  }),
);
const encodeSearch = Schema.encodeSync(Search);
const decodeSearch = Schema.decodeSync(Search);

const filesAtom = Atom.family((key: string) => {
  const { environmentId, query, folders } = decodeSearch(key);
  return Atom.make((get) => {
    const answers = folders.map((cwd) => ({
      cwd,
      result: get(
        projectEnvironment.searchEntries({
          environmentId,
          input: { cwd, query, limit: FILES_PER_PROJECT },
        }),
      ),
    }));
    return {
      isPending: answers.some(({ result }) => result.waiting),
      files: answers.flatMap(({ cwd, result }) =>
        AsyncResult.isSuccess(result)
          ? result.value.entries.map((entry) => ({ cwd, path: entry.path, kind: entry.kind }))
          : [],
      ),
    };
  }).pipe(Atom.withLabel("web-workspace-file-mentions"));
});
const NO_FILES_ATOM = Atom.make({
  isPending: false,
  files: [] as ReadonlyArray<{
    readonly cwd: string;
    readonly path: string;
    readonly kind: "file" | "directory";
  }>,
});

/**
 * What the @ menu offers in a workspace's window: threads and files of its projects, each with
 * its project's name, until the user searches all projects. The main window's menu is unchanged.
 */
export function useWorkspaceMentions(input: {
  readonly environmentId: EnvironmentId;
  readonly gitCwd: string | null;
  /** Null while the menu is closed. */
  readonly query: string | null;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  /** Not while the text answers a question: a clone may end long after the question. */
  readonly canAddProjects: boolean;
}) {
  const gt = useGT();
  const { environmentId, gitCwd, threads, projects } = input;
  const workspace = useWorkspace(useWorkspaceWindow());
  const [searchesAll, setSearchesAll] = useState(false);
  if (searchesAll && input.query === null) setSearchesAll(false);

  const query = input.query?.trim() ?? "";
  const debouncedQuery = useDebouncedValue(query, SEARCH_DELAY_MS);
  const offered =
    workspace === null || searchesAll
      ? projects
      : projects.filter(workspaceMembership(workspace, projects).has);
  // An agent reads files on its own machine only, and the thread's own folder is searched already.
  const others = offered.filter(
    (project) =>
      project.environmentId === environmentId &&
      !project.isScratch &&
      !project.archivedAt &&
      project.workspaceRoot !== gitCwd,
  );
  const isSearching = workspace !== null && query !== "" && debouncedQuery !== "";
  const { files, isPending } = useAtomValue(
    isSearching && others.length > 0
      ? filesAtom(
          encodeSearch({
            environmentId,
            query: debouncedQuery.slice(0, 256),
            folders: others.slice(0, MOST_PROJECTS).map((project) => project.workspaceRoot),
          }),
        )
      : NO_FILES_ATOM,
  );
  // Never waited for: what other machines have only adds rows below the files here.
  const elsewhere = useMentionsElsewhere({
    environmentId,
    gitCwd,
    query: workspace !== null && input.canAddProjects ? query : "",
    offered,
    projects,
  });
  if (workspace === null) {
    return {
      threads,
      projects,
      items: [] as ReadonlyArray<ComposerCommandItem>,
      isPending: false,
      withProject: (item: ComposerThreadItem) => item,
    };
  }

  const nameByFolder = new Map(others.map((project) => [project.workspaceRoot, project.title]));
  const projectNameById = new Map(
    projects.map((project) => [
      `${project.environmentId}:${project.id}`,
      project.isScratch ? gt`No project` : project.title,
    ]),
  );
  const threadByKey = new Map(
    threads.map((thread) => [`${thread.environmentId}:${thread.id}`, thread]),
  );
  const items: Array<ComposerCommandItem> = files.map(({ cwd, path, kind }) => {
    const folder = path.slice(0, Math.max(0, path.lastIndexOf("/")));
    const project = nameByFolder.get(cwd) ?? "";
    return {
      id: `path:${kind}:${cwd}:${path}`,
      type: "path",
      path: joinedPath(cwd, path),
      pathKind: kind,
      searchTarget: { environmentId, cwd: gitCwd, query },
      label: basenameOfPath(path).normalize("NFC"),
      description: (folder === "" ? project : `${project}/${folder}`).normalize("NFC"),
    };
  });
  items.push(...elsewhere);
  if (!searchesAll) {
    items.push({
      id: "search-all-projects",
      type: "search-all",
      run: () => setSearchesAll(true),
      label: gt`Search all projects`,
      description: "",
    });
  }
  return {
    threads: searchesAll ? threads : workspaceThreads(workspace, threads, projects).shown,
    projects: offered,
    items,
    isPending: isPending || (isSearching && query !== debouncedQuery),
    withProject: (item: ComposerThreadItem): ComposerThreadItem => {
      const thread = threadByKey.get(`${item.thread.environmentId}:${item.thread.threadId}`);
      const project = thread && projectNameById.get(`${thread.environmentId}:${thread.projectId}`);
      return project ? { ...item, description: `${item.description} · ${project}` } : item;
    },
  };
}
