import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";
import {
  entriesOfProjects,
  projectChanges,
  unreachableProjects,
  workspaceHasProject,
  workspaceProjectsOf,
  workspaceThreads,
  NO_PROJECT_ENTRY,
  noProjectChanges,
} from "./members";

const HERE = EnvironmentId.make("here");
const PGX = EnvironmentId.make("pgx");
const project = (id: string, options: { on?: EnvironmentId; repository?: string } = {}) => ({
  id: ProjectId.make(id),
  title: id,
  environmentId: options.on ?? HERE,
  workspaceRoot: `/code/${id}`,
  ...(id === "scratch" ? { isScratch: true as const } : {}),
  repositoryIdentity:
    options.repository === undefined
      ? null
      : {
          canonicalKey: options.repository,
          rootPath: `/code/${id}`,
          locator: {
            source: "git-remote" as const,
            remoteName: "origin",
            remoteUrl: `https://${options.repository}`,
          },
        },
});
const thread = (id: string, projectId: string, parent: string | null = null) => ({
  id: ThreadId.make(id),
  environmentId: HERE,
  projectId: ProjectId.make(projectId),
  lineage: {
    rootThreadId: ThreadId.make(parent ?? id),
    parentThreadId: parent === null ? null : ThreadId.make(parent),
    relationshipToParent: parent === null ? null : ("subagent" as const),
  },
});
const ids = (threads: ReadonlyArray<{ readonly id: string }>) => threads.map(({ id }) => id);
const label = (machine: EnvironmentId) => machine;

it("shows its projects' threads and the added ones, with what they started, but not hidden ones", () => {
  const app = project("app");
  const projects = [app, project("paper"), project("scratch")];
  const workspace = {
    projects: workspaceProjectsOf("app", [app], label),
    threads: new Set(["here:bell"]),
    hidden: new Set(["here:proxy"]),
  };
  const threads = [
    thread("design", "app"),
    thread("proxy", "app"),
    thread("proxy-child", "app", "proxy"),
    thread("draft", "paper"),
    thread("bell", "scratch"),
    thread("bell-child", "scratch", "bell"),
    thread("printers", "scratch"),
  ];
  const { shown, hidden } = workspaceThreads(workspace, threads, projects);
  expect(ids(shown)).toEqual(["design", "bell", "bell-child"]);
  expect(ids(hidden)).toEqual(["proxy"]);
});

it("holds every session without a project once that is ticked, but not the hidden ones", () => {
  const away = { ...project("scratch", { on: PGX }), id: ProjectId.make("scratch-there") };
  // A folder someone named like the row is a project of its own.
  const named = { ...project("folder"), title: "No project" };
  const projects = [project("app"), project("scratch"), away, named];
  const threads = [
    thread("design", "app"),
    thread("bell", "scratch"),
    { ...thread("printers", "scratch-there"), environmentId: PGX },
    thread("secret", "scratch"),
    thread("own", "folder"),
  ];
  const workspace = { projects: [NO_PROJECT_ENTRY], threads: new Set<string>() };
  const hidden = new Set(["here:secret"]);
  const listed = workspaceThreads({ ...workspace, hidden }, threads, projects);
  expect(ids(listed.shown)).toEqual(["bell", "printers"]);
  expect(ids(listed.hidden)).toEqual(["secret"]);
  expect(unreachableProjects(workspace, projects, new Set([HERE]))).toEqual([]);
  expect(noProjectChanges(workspace, true)).toEqual([]);
  expect(noProjectChanges(workspace, false)).toEqual([
    { kind: "removeProject", key: NO_PROJECT_ENTRY.key },
  ]);
  // Saving the project rows never touches it.
  expect(projectChanges(workspace, [], label)).toEqual([]);
});

it("finds a project whose key changed, and its copies on other machines by the key", () => {
  const before = project("app");
  const workspace = { projects: workspaceProjectsOf("app", [before], label) };
  const after = project("app", { repository: "github.com/me/app" });
  expect(workspaceHasProject(workspace, after)).toBe(true);
  expect(entriesOfProjects(workspace, [after])).toEqual(workspace.projects);

  const shared = { projects: workspaceProjectsOf("app", [after], label) };
  const copy = project("other", { on: PGX, repository: "github.com/me/app" });
  expect(workspaceHasProject(shared, copy)).toBe(true);
  expect(workspaceHasProject(shared, project("other"))).toBe(false);
});

it("says where a project is that this computer cannot see", () => {
  const thesis = project("thesis", { on: PGX, repository: "github.com/me/thesis" });
  const workspace = { projects: workspaceProjectsOf("thesis", [thesis], label) };
  const [away] = unreachableProjects(workspace, [project("app")], new Set([HERE]));
  expect(away?.machine).toEqual({ id: PGX, label: "pgx" });
  // The project left a machine that is connected.
  expect(unreachableProjects(workspace, [], new Set([HERE, PGX]))[0]?.machine).toBeNull();
  // A machine that is off keeps its projects listed, and any copy will do.
  expect(unreachableProjects(workspace, [thesis], new Set([HERE]))).toEqual([]);
  const copy = project("copy", { repository: "github.com/me/thesis" });
  expect(unreachableProjects(workspace, [copy], new Set([HERE]))).toEqual([]);
});

it("saves only what changed, and leaves a project alone that is not listed here", () => {
  const app = project("app");
  const thesis = project("thesis", { on: PGX, repository: "github.com/me/thesis" });
  const workspace = {
    projects: [
      ...workspaceProjectsOf("app", [app], label),
      ...workspaceProjectsOf("thesis", [thesis], label),
    ],
  };
  const group = (listed: ReturnType<typeof project>, ticked: boolean) => ({
    name: listed.id,
    projects: [listed],
    ticked,
  });
  const paper = project("paper");
  expect(projectChanges(workspace, [group(app, true), group(paper, false)], label)).toEqual([]);
  expect(projectChanges(workspace, [group(app, false), group(paper, true)], label)).toMatchObject([
    { kind: "addProject", project: { key: "folder/paper" } },
    { kind: "removeProject", key: "folder/app" },
  ]);
  const pushed = project("app", { repository: "github.com/me/app" });
  expect(projectChanges(workspace, [group(pushed, true)], label)).toMatchObject([
    { kind: "addProject", project: { key: "github.com/me/app" } },
    { kind: "removeProject", key: "folder/app" },
  ]);
});

it("keeps a copy on a machine that is off when the copy here changes its key", () => {
  const app = project("app", { repository: "github.com/me/app" });
  const elsewhere = project("app-there", { on: PGX, repository: "github.com/me/app" });
  const workspace = { projects: workspaceProjectsOf("app", [app, elsewhere], label) };
  const lost = { name: "app", projects: [project("app")], ticked: true };

  expect(projectChanges(workspace, [lost], label)).toMatchObject([
    { kind: "addProject", project: { key: "folder/app", copies: [{ machine: HERE }] } },
    {
      kind: "addProject",
      project: { key: "github.com/me/app", copies: [{ machine: PGX, projectId: "app-there" }] },
    },
  ]);
  const saved = {
    projects: projectChanges(workspace, [lost], label).flatMap((change) =>
      change.kind === "addProject" ? [change.project] : [],
    ),
  };
  expect(workspaceHasProject(saved, elsewhere)).toBe(true);
  expect(projectChanges(saved, [lost], label)).toEqual([]);
});

it("handles two copies that became two projects as two, whatever comes first", () => {
  const app = project("app", { repository: "github.com/me/app" });
  const fork = project("fork", { on: PGX, repository: "github.com/me/app" });
  const workspace = { projects: workspaceProjectsOf("app", [app, fork], label) };
  const moved = project("fork", { on: PGX, repository: "github.com/you/app" });
  const rows = (ticked: { app: boolean; fork: boolean }) => [
    { name: "app", projects: [app], ticked: ticked.app },
    { name: "fork", projects: [moved], ticked: ticked.fork },
  ];
  const keysAfter = (changes: ReturnType<typeof projectChanges>) =>
    changes.map((change) =>
      change.kind === "addProject"
        ? [change.project.key, ...change.project.copies.map(({ projectId }) => projectId)]
        : change,
    );

  for (const order of [rows, (ticked: Parameters<typeof rows>[0]) => rows(ticked).toReversed()]) {
    expect(keysAfter(projectChanges(workspace, order({ app: false, fork: true }), label))).toEqual([
      ["github.com/you/app", "fork"],
      { kind: "removeProject", key: "github.com/me/app" },
    ]);
    expect(keysAfter(projectChanges(workspace, order({ app: true, fork: false }), label))).toEqual([
      ["github.com/me/app", "app"],
    ]);
  }
});
