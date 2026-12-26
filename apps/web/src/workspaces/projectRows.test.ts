import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";
import { buildSidebarProjectSnapshots } from "../sidebarProjectGrouping";
import { projectChanges, workspaceMembership, workspaceProjectsOf } from "./members";
import { awayRows, projectRows, filterChoices, onePerProject } from "./projectRows";
import type { WorkspaceProject } from "./types";

const HERE = EnvironmentId.make("here");
const LAPTOP = EnvironmentId.make("laptop");
const SERVER = EnvironmentId.make("server");
const label = (machine: EnvironmentId) => machine;

const project = (
  title: string,
  machine: EnvironmentId,
  repository: string | null,
  id = `${title}-${machine}`,
): EnvironmentProject => {
  const [, owner, name] = repository?.split("/") ?? [];
  const workspaceRoot = `/code/${id}`;
  return {
    id: ProjectId.make(id),
    environmentId: machine,
    title,
    workspaceRoot,
    repositoryIdentity:
      repository === null
        ? null
        : {
            canonicalKey: repository,
            displayName: `${owner}/${name}`,
            owner: owner!,
            name: name!,
            rootPath: workspaceRoot,
            locator: {
              source: "git-remote",
              remoteName: "origin",
              remoteUrl: `https://${repository}`,
            },
          },
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
};

const rowsOf = (
  projects: ReadonlyArray<EnvironmentProject>,
  held: ReadonlyArray<WorkspaceProject> = [],
  sidebarProjectGroupingMode: "repository" | "separate" = "repository",
) =>
  projectRows(
    buildSidebarProjectSnapshots({
      projects,
      settings: { sidebarProjectGroupingMode, sidebarProjectGroupingOverrides: {} },
      primaryEnvironmentId: HERE,
      resolveEnvironmentLabel: label,
    }),
    projects,
    { projects: held },
  );
const shown = (rows: ReturnType<typeof rowsOf>) =>
  rows.map(({ name, difference }) => [
    name,
    difference && ("text" in difference ? difference.text : difference.kind),
  ]);
const entryOf = (entry: EnvironmentProject) => workspaceProjectsOf(entry.title, [entry], label);

const APP = "github.com/me/app";
const app = project("app", HERE, APP);
const appOnLaptop = project("app", LAPTOP, APP);
const goneApp = project("app", SERVER, null);

it("lists a project once, whatever its machines and the list's grouping", () => {
  const all = [goneApp, app, appOnLaptop];
  expect(shown(rowsOf(all))).toEqual([["app", null]]);
  expect(shown(rowsOf(all, [], "separate"))).toEqual([["app", null]]);
  expect(shown(rowsOf([project("notes", HERE, null), project("Notes", LAPTOP, null)]))).toEqual([
    ["notes", null],
  ]);
});

it("guesses nothing where a name means two projects, and says what differs", () => {
  const other = project("app", LAPTOP, "github.com/them/app");
  expect(shown(rowsOf([app, other, goneApp]))).toEqual([
    ["app", "me"],
    ["app", "them"],
    ["app", "noRepository"],
  ]);
  const mirror = project("app", LAPTOP, "gitlab.com/me/app");
  expect(shown(rowsOf([app, mirror]))).toEqual([
    ["app", APP],
    ["app", "gitlab.com/me/app"],
  ]);
  const twice = [project("notes", HERE, null, "a"), project("notes", HERE, null, "b")];
  expect(shown(rowsOf([...twice, project("notes", LAPTOP, null, "c")]))).toEqual([
    ["notes", "/code/a"],
    ["notes", "/code/b"],
    ["notes", "/code/c"],
  ]);
});

it("ticks the row of a workspace that holds one copy, and saves without losing any", () => {
  const awayCopy = entryOf(project("app", EnvironmentId.make("off"), null));
  for (const held of [entryOf(goneApp), entryOf(app), [...entryOf(goneApp), ...awayCopy]]) {
    const workspace = { projects: held };
    const all = [app, appOnLaptop, goneApp];
    const rows = rowsOf(all, held);
    expect(rows.map((row) => row.held)).toEqual([true]);
    expect(awayRows(workspace, all, new Set([HERE, LAPTOP, SERVER]))).toEqual([]);
    const save = (ticked: boolean) =>
      projectChanges(
        workspace,
        rows.map((row) => ({ name: row.name, projects: row.projects, away: row.away, ticked })),
        label,
      );
    const kept = save(true);
    expect(kept.filter((change) => change.kind !== "addProject")).toEqual([]);
    const keys = kept.flatMap((change) =>
      change.kind === "addProject" ? [change.project.key] : [],
    );
    expect(new Set([...held.map(({ key }) => key), ...keys])).toEqual(
      new Set([APP, `folder/${goneApp.id}`, ...held.map(({ key }) => key)]),
    );
    expect(save(false)).toEqual(held.map(({ key }) => ({ kind: "removeProject", key })));
  }
});

it("covers a copy that is added later, but not another project of that name", () => {
  const notes = project("notes", HERE, null);
  const later = project("notes", LAPTOP, null);
  expect(workspaceMembership({ projects: entryOf(notes) }, [notes, later]).has(later)).toBe(true);
  const other = project("app", LAPTOP, "github.com/them/app");
  const { has } = workspaceMembership({ projects: entryOf(app) }, [app, other, goneApp]);
  expect([app, other, goneApp].map(has)).toEqual([true, false, false]);
});

it("offers a project once in a picker, with every copy behind it", () => {
  const other = project("app", SERVER, "github.com/else/app", "else-app");
  const all = [goneApp, app, appOnLaptop, other];
  const groups = buildSidebarProjectSnapshots({
    projects: all,
    settings: { sidebarProjectGroupingMode: "separate", sidebarProjectGroupingOverrides: {} },
    primaryEnvironmentId: HERE,
    resolveEnvironmentLabel: label,
  });
  const picked = onePerProject(groups, all).map(({ displayName, memberProjects }) => [
    displayName,
    memberProjects.map(({ id }) => id).toSorted(),
  ]);
  // The copy without a repository could be either project, so it is neither.
  expect(picked).toHaveLength(3);
  expect(picked).toContainEqual(["app · me", [app.id, appOnLaptop.id].toSorted()]);
  expect(picked).toContainEqual(["app · else", [other.id]]);
});

it("filters by one copy of a project, but keeps two folders on one machine apart", () => {
  const choices = (projects: ReadonlyArray<EnvironmentProject>) =>
    filterChoices(projects, ({ environmentId }) => (environmentId === LAPTOP ? 0 : 1)).map(
      ({ project, copies }) => [project.id, copies.length],
    );
  expect(choices([app, appOnLaptop])).toEqual([[appOnLaptop.id, 2]]);
  expect(choices([app, project("app", HERE, APP, "second")])).toEqual([
    [app.id, 1],
    ["second", 1],
  ]);
});
