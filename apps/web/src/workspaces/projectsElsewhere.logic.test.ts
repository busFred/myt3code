import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";

import { projectsElsewhere } from "./projectsElsewhere.logic";

const HERE = EnvironmentId.make("here");
const ALPHA = EnvironmentId.make("alpha");
const BETA = EnvironmentId.make("beta");
const project = (
  id: string,
  on: EnvironmentId,
  options: { repository?: string | null; folder?: string; archivedAt?: string } = {},
) => {
  const { repository = id, folder = "", archivedAt = null } = options;
  return {
    id: ProjectId.make(`${id}-${on}`),
    environmentId: on,
    title: id,
    workspaceRoot: `/code/${id}${folder}`,
    archivedAt,
    repositoryIdentity:
      repository === null
        ? null
        : {
            canonicalKey: `example.test/acme/${repository}`,
            rootPath: `/code/${id}`,
            locator: {
              source: "git-remote",
              remoteName: "origin",
              remoteUrl: `https://example.test/acme/${repository}.git`,
            },
          },
  } as unknown as EnvironmentProject;
};
const find = (projects: ReadonlyArray<EnvironmentProject>, searchable = [HERE, ALPHA, BETA]) =>
  projectsElsewhere({
    environmentId: HERE,
    offered: projects,
    projects,
    grouping: { sidebarProjectGroupingMode: "repository", sidebarProjectGroupingOverrides: {} },
    searchable: new Set(searchable),
  }).map(({ project: { title }, machines }) => [title, ...machines]);

it("offers each project that could be added here, once, from a machine that answers", () => {
  const projects = [
    project("app", HERE),
    project("app", ALPHA),
    project("notes", ALPHA),
    project("notes", BETA),
    project("no-remote", ALPHA, { repository: null }),
    project("archived", ALPHA, { archivedAt: "2026-01-01T00:00:00.000Z" }),
    // The clone window counts the repository as here already.
    project("docs", ALPHA, { repository: "app", folder: "/docs" }),
  ];
  expect(find(projects)).toEqual([["notes", ALPHA, BETA]]);
  expect(find(projects, [HERE, BETA])).toEqual([["notes", BETA, ALPHA]]);
  expect(find(projects, [])).toEqual([]);
});

it("counts a finished clone in another folder as a copy", () => {
  const original = project("notes", ALPHA);
  const clone = project("notes-2", HERE, { repository: "notes" });
  expect(find([original])).toHaveLength(1);
  expect(find([original, clone])).toEqual([]);
});

it("searches at most four projects on a machine and eight in all", () => {
  const many = [ALPHA, BETA, EnvironmentId.make("gamma")].flatMap((machine) =>
    [1, 2, 3, 4, 5, 6].map((number) => project(`${machine}-${number}`, machine)),
  );
  const found = find(many, [ALPHA, BETA, EnvironmentId.make("gamma")]);
  expect(found).toHaveLength(8);
  expect(found.filter(([, machine]) => machine === ALPHA)).toHaveLength(4);
});
