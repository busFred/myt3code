import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import { selectProjectGroupingSettings } from "@t3tools/client-runtime/state/project-grouping";
import { AuthFilesystemReadScope, AuthSourceControlWriteScope } from "@t3tools/contracts/auth";
import {
  type EnvironmentId,
  EnvironmentId as EnvironmentIdSchema,
} from "@t3tools/contracts/baseSchemas";
import type { EnvironmentMachineKind } from "@t3tools/contracts/environment";
import { resolveEnvironmentMachineKind } from "@t3tools/contracts/server";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useGT } from "gt-react";

import type { ComposerCommandItem } from "../components/chat/ComposerCommandMenu";
import { canTakeProject } from "../hooks/useAddProjectTargets";
import { useClientSettings } from "../hooks/useSettings";
import { basenameOfPath } from "../pierre-icons";
import { environmentPresentations } from "../state/presentation";
import { projectEnvironment } from "../state/projects";
import { useDebouncedValue } from "../state/queries";
import { environmentSession, sessionHasScope } from "../state/session";
import { addMentionedProject, useProjectsBeingAdded } from "./addMentionedProject";
import { projectsElsewhere } from "./projectsElsewhere.logic";

const FILES_PER_PROJECT = 5;
/** Longer than for the files here: each search goes to every other machine. */
const SEARCH_DELAY_MS = 300;

interface Machine {
  readonly label: string;
  readonly kind: EnvironmentMachineKind;
}

/** The machines that can be searched now; none while this one cannot take a project. */
const machinesAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): ReadonlyMap<EnvironmentId, Machine> => {
    const machines = new Map<EnvironmentId, Machine>();
    const presentations = get(environmentPresentations.presentationsAtom);
    const here = presentations.get(environmentId);
    const can = (id: EnvironmentId, scope: Parameters<typeof sessionHasScope>[1]) =>
      sessionHasScope(get(environmentSession.sessionStateAtom(id)), scope);
    if (!here || !canTakeProject(here, can(environmentId, AuthSourceControlWriteScope))) {
      return machines;
    }
    for (const [id, { connection, entry, serverConfig }] of presentations) {
      if (connection.phase !== "connected" || !can(id, AuthFilesystemReadScope)) continue;
      machines.set(id, {
        label: entry.target.label,
        kind: resolveEnvironmentMachineKind(serverConfig),
      });
    }
    return machines;
  }).pipe(Atom.withLabel("web-workspace-mention-machines")),
);
const NO_MACHINES_ATOM = Atom.make<ReadonlyMap<EnvironmentId, Machine>>(new Map());

const Search = Schema.fromJsonString(
  Schema.Struct({
    query: Schema.String,
    folders: Schema.Array(
      Schema.Struct({ environmentId: EnvironmentIdSchema, cwd: Schema.String }),
    ),
  }),
);
const encodeSearch = Schema.encodeSync(Search);
const decodeSearch = Schema.decodeSync(Search);

type EntriesAtom = ReturnType<typeof projectEnvironment.searchEntries>;
const unansweredAtom = Atom.make(() => new Map<EnvironmentId, ReadonlySet<EntriesAtom>>()).pipe(
  Atom.keepAlive,
  Atom.withLabel("web-workspace-unanswered-searches"),
);

/** A machine that has not answered yet gets no further search, so a silent one is asked once. */
const filesAtom = Atom.family((search: string) => {
  const { query, folders } = decodeSearch(search);
  const all = folders.map(({ environmentId, cwd }) => ({
    environmentId,
    cwd,
    atom: projectEnvironment.searchEntries({
      environmentId,
      input: { cwd, query, limit: FILES_PER_PROJECT },
    }),
  }));
  const machines = [...new Set(folders.map(({ environmentId }) => environmentId))];
  return Atom.make((get) => {
    const unanswered = get(unansweredAtom);
    return machines.flatMap((environmentId) => {
      const searches = all.filter((one) => one.environmentId === environmentId);
      const own = new Set(searches.map(({ atom }) => atom));
      const earlier = [...(unanswered.get(environmentId) ?? [])].filter(
        (atom) => !own.has(atom) && get(atom).waiting,
      );
      if (earlier.length > 0) return [];
      const answers = searches.map(({ cwd, atom }) => ({ cwd, atom, result: get(atom) }));
      unanswered.set(
        environmentId,
        new Set(answers.filter(({ result }) => result.waiting).map(({ atom }) => atom)),
      );
      return answers.flatMap(({ cwd, result }) =>
        AsyncResult.isSuccess(result)
          ? result.value.entries.map(({ path, kind }) => ({ environmentId, cwd, path, kind }))
          : [],
      );
    });
  }).pipe(Atom.withLabel("web-workspace-file-mentions-elsewhere"));
});
const NO_FILES_ATOM = Atom.make<Atom.Type<ReturnType<typeof filesAtom>>>([]);

/** Files of the offered projects that have no copy on this machine but could be added to it. */
export function useMentionsElsewhere(input: {
  readonly environmentId: EnvironmentId;
  readonly gitCwd: string | null;
  /** Empty while nothing is searched. */
  readonly query: string;
  readonly offered: ReadonlyArray<EnvironmentProject>;
  readonly projects: ReadonlyArray<EnvironmentProject>;
}): ReadonlyArray<ComposerCommandItem> {
  const gt = useGT();
  const { environmentId, gitCwd, query } = input;
  const debouncedQuery = useDebouncedValue(query, SEARCH_DELAY_MS);
  const isSearching = query !== "" && debouncedQuery !== "";
  const machines = useAtomValue(isSearching ? machinesAtom(environmentId) : NO_MACHINES_ATOM);
  const grouping = useClientSettings(selectProjectGroupingSettings);
  const beingAdded = useProjectsBeingAdded(environmentId);
  const elsewhere =
    machines.size === 0
      ? []
      : projectsElsewhere({
          environmentId,
          offered: input.offered,
          projects: input.projects,
          grouping,
          searchable: new Set(machines.keys()),
        }).filter(({ key }) => !beingAdded.has(key));
  const files = useAtomValue(
    elsewhere.length === 0
      ? NO_FILES_ATOM
      : filesAtom(
          encodeSearch({
            query: debouncedQuery.slice(0, 256),
            folders: elsewhere.map(({ project }) => ({
              environmentId: project.environmentId,
              cwd: project.workspaceRoot,
            })),
          }),
        ),
  );
  return files.flatMap(({ environmentId: machineId, cwd, path, kind }) => {
    const found = elsewhere.find(
      ({ project }) => project.environmentId === machineId && project.workspaceRoot === cwd,
    );
    const machine = machines.get(machineId);
    const here = machines.get(environmentId);
    if (!found || !machine) return [];
    const folder = path.slice(0, Math.max(0, path.lastIndexOf("/")));
    const { title } = found.project;
    const others = found.machines.flatMap((id) => machines.get(id)?.label ?? []);
    return {
      id: `path:${kind}:${machineId}:${cwd}:${path}`,
      type: "path" as const,
      path,
      pathKind: kind,
      searchTarget: { environmentId, cwd: gitCwd, query },
      label: basenameOfPath(path).normalize("NFC"),
      description: (folder === "" ? title : `${title}/${folder}`).normalize("NFC"),
      elsewhere: {
        machine: machine.kind,
        label: gt`on ${{ machine: machine.label }}`,
        add: (mention) =>
          addMentionedProject({
            ...mention,
            environmentId,
            projectKey: found.key,
            project: found.project,
            path,
            reason: gt`This chat runs on ${{ here: here?.label ?? "" }}, and ${{ project: title }} is only on ${{ machines: others.join(", ") }}. Add it here to use its files with @.`,
          }),
      },
    };
  });
}
