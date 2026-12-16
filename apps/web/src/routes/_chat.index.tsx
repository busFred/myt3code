import { workspaceAreaProps } from "../lib/workspaceFocus";
import { RefreshIcon } from "~/components/ui/refresh-icon";
import { deadlineAfter } from "@t3tools/client-runtime/clock";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { createFileRoute, useRouter } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { isElectron } from "../env";
import { NoProjectsHero } from "../components/NoProjectsHero";
import { sortScopedProjectsForSidebar } from "../components/Sidebar.logic";
import { Button } from "../components/ui/button";
import { HostedEmptyState } from "../components/HostedEmptyState";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../components/ui/empty";
import { SidebarInset } from "../components/ui/sidebar";
import { WorkspacePageHeader } from "../components/WorkspacePageHeader";
import { useDeadlinePassed } from "../hooks/useDeadline";
import { useScratchProject } from "../hooks/useScratchProject";
import { useClientSettings } from "../hooks/useSettings";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import {
  readProject,
  useAllEnvironmentShellsBootstrapped,
  useProjects,
  useVisibleThreadShells,
} from "../state/entities";
import {
  useConnectedEnvironmentIds,
  useEnvironments,
  usePrimaryEnvironment,
  usePrimaryEnvironmentId,
} from "../state/environments";
import {
  environmentConnectionSettlingAtom,
  expectsPrimaryEnvironment,
  useEnvironmentShellHasSnapshot,
} from "../state/shell";

const PRIMARY_STARTUP_TIMEOUT_MS = 5_000;

function ChatIndexRouteView() {
  const { authGateState } = Route.useRouteContext();
  const { environments, isReady } = useEnvironments();

  if (authGateState.status === "hosted-static") {
    if (!isReady) return null;
    if (environments.length === 0) return <HostedEmptyState />;
  }

  return <IndexDraftLanding />;
}

const SCRATCH_ROOT_WAIT_MS = 3000;

function IndexDraftLanding() {
  const projects = useProjects();
  const threads = useVisibleThreadShells();
  const bootstrapped = useAllEnvironmentShellsBootstrapped();
  const primary = usePrimaryEnvironment();
  const primaryHasSnapshot = useEnvironmentShellHasSnapshot(primary?.environmentId ?? null);
  const connected = useConnectedEnvironmentIds();
  const handleNewThread = useNewThreadHandler();
  const router = useRouter();
  const onOpen = useClientSettings((settings) => settings.onOpen);
  const { environments, isReady } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const scratch = useScratchProject();
  const scratchEnvironmentId = scratch.scratchEnvironmentId(null);
  // Only this machine's scratch chat counts; otherwise the last project opens as before.
  const noProjectTarget =
    onOpen === "noProject" && scratchEnvironmentId === primaryEnvironmentId
      ? scratchEnvironmentId
      : null;
  const primary = environments.find(
    (environment) => environment.environmentId === primaryEnvironmentId,
  );
  // Cached shells can bootstrap before this machine reconnects, so wait for its own answer;
  // like the shell bootstrap, two failed retries count as offline and fall back.
  const primaryConnectionSettling = useAtomValue(
    environmentConnectionSettlingAtom(primary === undefined ? null : primary.environmentId),
  );
  const primarySettling =
    primary !== undefined &&
    (primaryConnectionSettling ||
      (primary.connection.phase === "connected" && primary.serverConfig == null));
  // A Git check that timed out on a busy machine sends the scratch root after the config.
  const scratchRootMayArrive =
    onOpen === "noProject" &&
    primary?.connection.phase === "connected" &&
    primary.serverConfig != null &&
    primary.serverConfig.scratchWorkspaceRoot == null;
  const [scratchRootWaitOver, setScratchRootWaitOver] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- bounds the wait for a late scratch root before falling back to the last project
  useEffect(() => {
    if (!scratchRootMayArrive) return;
    const timer = window.setTimeout(() => setScratchRootWaitOver(true), SCRATCH_ROOT_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [scratchRootMayArrive]);
  const waitingForNoProjectTarget =
    onOpen === "noProject" &&
    noProjectTarget === null &&
    (!isReady ||
      primarySettling ||
      (scratchRootMayArrive && !scratchRootWaitOver) ||
      (primary === undefined && !bootstrapped));
  const openScratchProject = useEffectEvent((environmentId: EnvironmentId) =>
    scratch.openScratchProject(environmentId),
  );
  // Read at effect time; this page can stay mounted while the router is already navigating away.
  const isStillOnIndex = useEffectEvent(() => router.state.location.pathname === "/");
  const startedAttemptRef = useRef<number | null>(null);
  const [startState, setStartState] = useState({ failed: false, retryRequest: 0 });

  // A linked machine's cache can beat primary discovery. Bound the wait in case
  // discovery fails before the primary even has a connection state.
  const [deadline] = useState(() => deadlineAfter(PRIMARY_STARTUP_TIMEOUT_MS));
  const phase = primary?.connection.phase ?? "available";
  const starting = phase === "available" || phase === "connecting";
  const waitingForPrimary =
    !bootstrapped &&
    !primaryHasSnapshot &&
    (starting || phase === "connected") &&
    expectsPrimaryEnvironment();
  const timedOut = useDeadlinePassed(waitingForPrimary ? deadline : null);

  const recentProjects = sortScopedProjectsForSidebar(
    projects.filter((project) => project.archivedAt == null),
    threads,
    "updated_at",
  );
  // Keep the primary's cached projects usable while it connects. If every
  // machine is offline, preserve the existing recency order.
  const availableProject = recentProjects.find(
    (project) =>
      connected.includes(project.environmentId) ||
      (starting && project.environmentId === primary?.environmentId),
  );
  const mostRecentProject =
    waitingForPrimary && !timedOut ? null : (availableProject ?? recentProjects[0] ?? null);
  const attempt = startState.retryRequest;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts a draft thread in the most recent project and navigates to it while still on the index
  useEffect(() => {
    // Starting a draft after the user has left would replace the page they picked.
    if (startedAttemptRef.current === attempt || waitingForNoProjectTarget || !isStillOnIndex()) {
      return;
    }
    let start: () => Promise<Awaited<ReturnType<typeof handleNewThread>> | undefined>;
    if (noProjectTarget === null) {
      if (mostRecentProject === null) return;
      const projectRef = scopeProjectRef(mostRecentProject.environmentId, mostRecentProject.id);
      if (readProject(projectRef) === null) return;
      start = () => handleNewThread(projectRef, { replace: true });
    } else {
      const environmentId = noProjectTarget;
      start = async () => {
        const project = await openScratchProject(environmentId);
        // openScratchProject already reported the failure.
        if (project === null) throw new Error("No scratch project");
        // Treated like a cancelled start: no retry once the user has left.
        if (!isStillOnIndex()) return undefined;
        return handleNewThread(scopeProjectRef(project.environmentId, project.id), {
          replace: true,
        });
      };
    }
    startedAttemptRef.current = attempt;
    void start()
      .then((opened) => {
        if (opened === null) {
          setStartState((state) => ({ ...state, retryRequest: state.retryRequest + 1 }));
        }
      })
      .catch(() => {
        setStartState((state) => ({ ...state, failed: true }));
      });
  }, [attempt, handleNewThread, mostRecentProject, noProjectTarget, waitingForNoProjectTarget]);

  if (mostRecentProject !== null || noProjectTarget !== null || waitingForNoProjectTarget) {
    return startState.failed ? (
      <DraftStartError
        noProject={noProjectTarget !== null}
        onRetry={() => {
          setStartState((state) => ({
            failed: false,
            retryRequest: state.retryRequest + 1,
          }));
        }}
      />
    ) : null;
  }
  // A pending environment cannot prove the workspace is empty.
  return bootstrapped ? <NoProjectsHero /> : null;
}

function DraftStartError({
  onRetry,
  noProject,
}: {
  readonly onRetry: () => void;
  readonly noProject: boolean;
}) {
  const gt = useGT();
  const contentArea = workspaceAreaProps("home", 1, gt({ context: "the home screen" })`Home`);
  return (
    <SidebarInset
      {...contentArea}
      role="main"
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      {isElectron ? <WorkspacePageHeader electron /> : null}
      <Empty className="flex-1">
        <EmptyHeader className="max-w-md">
          <EmptyTitle>
            <T>Couldn’t start a new thread</T>
          </EmptyTitle>
          <EmptyDescription>
            {noProject ? (
              <T>Try opening the draft again.</T>
            ) : (
              <T>The project is still available. Try opening the draft again.</T>
            )}
          </EmptyDescription>
          <div className="mt-5 flex justify-center">
            <Button size="sm" onClick={onRetry}>
              <RefreshIcon size="md" />
              <T>Try again</T>
            </Button>
          </div>
        </EmptyHeader>
      </Empty>
    </SidebarInset>
  );
}

export const Route = createFileRoute("/_chat/")({
  component: ChatIndexRouteView,
});
