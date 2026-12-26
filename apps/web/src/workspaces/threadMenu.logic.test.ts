import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { mSource } from "gt-react";
import { expect, it } from "vite-plus/test";

import { buildWorkspaceMenuItems, workspaceMenuChanges } from "./threadMenu.logic";
import type { Workspace } from "./types";

const HERE = EnvironmentId.make("here");
const thread = (id: string, projectId: string) => ({
  id: ThreadId.make(id),
  environmentId: HERE,
  projectId: ProjectId.make(projectId),
  lineage: { rootThreadId: ThreadId.make(id), parentThreadId: null, relationshipToParent: null },
});
const project = (id: string) => ({
  id: ProjectId.make(id),
  environmentId: HERE,
  title: id,
  workspaceRoot: `/code/${id}`,
  repositoryIdentity: null,
});
const workspace = (id: string, options: Partial<Workspace>): Workspace => ({
  id,
  name: id,
  projects: [],
  threads: new Set(),
  hidden: new Set(),
  ...options,
});
const App = workspace("App", { projects: [{ key: "folder/app", name: "app", copies: [] }] });
const Lab = workspace("Lab", {
  threads: new Set(["here:loose"]),
  hidden: new Set(["here:design"]),
});
const input = (threadKeys: ReadonlyArray<string>, workspaces = [App, Lab]) => ({
  threadKeys,
  workspaces,
  threads: [thread("loose", "scratch"), thread("design", "app")],
  projects: [{ ...project("scratch"), isScratch: true as const }, project("app")],
});
const labels = (menu: ReturnType<typeof input>, windowWorkspaceId: string | null = null) =>
  buildWorkspaceMenuItems(menu, windowWorkspaceId, mSource).map((item) =>
    item.children ? [item.label, ...item.children.map((child) => child.label)] : item.label,
  );

it("offers the workspaces that do not have a thread, and to take out one added by itself", () => {
  expect(labels(input(["here:loose"]))).toEqual([
    ["Add to workspace", "App", "New workspace…"],
    "Remove from Lab",
  ]);
  expect(labels(input(["here:design"]))).toEqual([["Add to workspace", "Lab", "New workspace…"]]);
  expect(labels(input(["here:design"]), "App")).toEqual([
    "Hide in this workspace",
    ["Add to workspace", "Lab", "New workspace…"],
  ]);
  expect(labels(input(["here:loose", "here:design"]), "Lab")).toEqual([
    "Hide in this workspace (2)",
    ["Add to workspace (2)", "App", "Lab", "New workspace…"],
    "Remove from this workspace (1)",
  ]);
  expect(labels(input(["here:loose"], []))).toEqual(["Add to new workspace…"]);
});

it("adds only what is missing, and shows what was hidden there", () => {
  expect(
    workspaceMenuChanges(input(["here:loose", "here:design"]), "workspace:addThread:Lab"),
  ).toEqual({
    id: "Lab",
    changes: [
      { kind: "addThread", threadKey: "here:design" },
      { kind: "showThread", threadKey: "here:design" },
    ],
    remembered: 1,
  });
});
