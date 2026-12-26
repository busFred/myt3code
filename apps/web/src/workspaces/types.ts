import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";

export type WorkspaceId = string;

export interface WorkspaceProject {
  /** `everywhereProjectKey`: the same for every copy of a repository. */
  readonly key: string;
  readonly name: string;
  /** Where it was last seen, for a project this computer cannot reach, or one whose key changed. */
  readonly copies: ReadonlyArray<{
    readonly machine: EnvironmentId;
    readonly label: string;
    readonly projectId: ProjectId;
  }>;
}

/** A named group of projects with a window of its own. It owns no threads. */
export interface Workspace {
  readonly id: WorkspaceId;
  readonly name: string;
  readonly projects: ReadonlyArray<WorkspaceProject>;
  /** Single threads that belong to it, of any project or none, by scoped thread key. */
  readonly threads: ReadonlySet<string>;
  /** Threads left out of it, by scoped thread key. */
  readonly hidden: ReadonlySet<string>;
}

export type WorkspaceInput = Pick<Workspace, "name" | "projects"> & {
  /** Scoped thread keys. */
  readonly threads?: ReadonlyArray<string>;
};

export type WorkspaceChange =
  | { readonly kind: "name"; readonly name: string }
  | { readonly kind: "addProject"; readonly project: WorkspaceProject }
  | { readonly kind: "removeProject"; readonly key: string }
  | {
      readonly kind: "addThread" | "removeThread" | "hideThread" | "showThread";
      readonly threadKey: string;
    };
