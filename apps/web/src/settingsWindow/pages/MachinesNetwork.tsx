import { useAtomValue } from "@effect/atom-react";
import { managedCapabilityDenial } from "@t3tools/client-runtime/contract-labels";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { allowsPreviewTunnel } from "@t3tools/contracts/managedPolicy";
import {
  AuthAccessWriteScope,
  AuthEnvironmentMaintainScope,
  AuthRelayReadScope,
  AuthRelayWriteScope,
} from "@t3tools/contracts/auth";
import type { AuthSessionId, EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { hasCloudPublicConfig } from "~/cloud/publicConfig";
import { useCloudLinkController } from "~/cloud/useCloudLinkController";
import { retryClerkLoad, useClerkLoadFailed } from "~/components/clerk/clerkLoadFailure";
import { useT3ConnectAuthPrompt } from "~/components/clerk/useT3ConnectAuthPrompt";
import { useCopyMcpUrl } from "~/components/settings/SavedEnvironmentRows";
import { requestConfirmDialog } from "~/confirmDialog";
import { useUpdateEnvironmentSettings } from "~/hooks/useSettings";
import { isLocalEnvironmentDisabled } from "~/localEnvironment";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { authEnvironment } from "~/state/auth";
import { type EnvironmentPresentation, useEnvironments } from "~/state/environments";
import { useEnvironmentScope } from "~/state/session";

import { useSettingsWindowLocation } from "../location";
import { ConnectAccountScreen } from "../machines/ConnectAccountScreen";
import { useMcpUrl } from "../machines/useMcpUrl";
import { useNetworkMachine } from "../machines/useNetworkMachine";
import { machineListAtom } from "../machines/machinesState";
import { useDesktopNetwork } from "../machines/useDesktopNetwork";
import { ButtonControl, SelectControl, SwitchControl } from "../ui/controls";
import { Page } from "../ui/Page";
import { Row } from "../ui/Row";
import { Section } from "../ui/Section";

export default function MachinesNetwork() {
  const gt = useGT();
  const { screen } = useSettingsWindowLocation();
  const { machines, machine, isHere, choose } = useNetworkMachine();
  if (screen?.name === "account" && hasCloudPublicConfig()) return <ConnectAccountScreen />;
  const several = machines.length > 1 && machine !== undefined;
  return (
    <Page id="machines-network">
      {several ? (
        <div className="mt-2.5 flex items-center gap-2 text-sm">
          <T context="before the name of a machine">On</T>
          <SelectControl
            label={gt`Machine`}
            value={machine.environmentId}
            options={machines.map(({ environmentId, label }) => ({ value: environmentId, label }))}
            onChange={choose}
          />
        </div>
      ) : null}
      {machine === undefined ? (
        <Row
          name={<T>No machine here</T>}
          help={<T>This app runs no T3 Code server, so there is nothing to reach.</T>}
        />
      ) : (
        <NetworkOf
          key={machine.environmentId}
          environment={machine}
          isHere={isHere}
          named={several}
        />
      )}
    </Page>
  );
}

function NetworkOf({
  environment,
  isHere,
  named,
}: {
  readonly environment: EnvironmentPresentation;
  readonly isHere: boolean;
  /** The page says which machine this is. */
  readonly named: boolean;
}) {
  const { environmentId } = environment;
  const canReadRelay = useEnvironmentScope(environmentId, AuthRelayReadScope);
  const connect = hasCloudPublicConfig() && canReadRelay;
  // The desktop app changes only the server it runs itself.
  const canMaintain =
    useEnvironmentScope(environmentId, AuthEnvironmentMaintainScope) &&
    isHere &&
    window.desktopBridge !== undefined &&
    !isLocalEnvironmentDisabled();
  return (
    <>
      {canMaintain || connect ? (
        <Section id="network-reach" ofOneMachine={named}>
          {canMaintain ? <LocalNetwork environment={environment} /> : null}
          {connect ? <Connect environmentId={environmentId} part="reach" /> : null}
        </Section>
      ) : null}
      {environment.serverConfig?.settings.requireConnectDeviceApproval !== undefined ? (
        <Section id="network-joining" ofOneMachine={named}>
          <Joining environment={environment} />
        </Section>
      ) : null}
      <Section id="network-others" ofOneMachine={named}>
        <LocalPages environment={environment} />
        <McpAddress environment={environment} isHere={isHere} />
        {connect ? <Connect environmentId={environmentId} part="others" /> : null}
      </Section>
      <OutsideAgents environment={environment} />
    </>
  );
}

function LocalNetwork({ environment }: { readonly environment: EnvironmentPresentation }) {
  const gt = useGT();
  const m = useMessages();
  const { state, error, busy, tailscale, setNetwork, setTailscale } = useDesktopNetwork();
  // Turning remote access off stays possible; only the way in is managed.
  const denial = managedCapabilityDenial(
    environment.serverConfig?.managedPolicy,
    "remoteClients",
    m,
  );
  const open = state?.mode === "network-accessible";
  const served = state?.tailscaleServeEnabled === true;
  return (
    <>
      <Row
        id="network-access"
        help={
          error ??
          (open && state.endpointUrl
            ? gt`Reachable at ${{ url: state.endpointUrl }}`
            : open
              ? undefined
              : denial)
        }
        control={
          <SwitchControl
            checked={open}
            disabled={state === null || busy || (!open && denial !== undefined)}
            onChange={(on) => void setNetwork(on)}
          />
        }
      />
      <Row
        id="tailscale-https"
        help={
          served && tailscale !== null
            ? tailscale.httpBaseUrl
            : tailscale === null && !served && state?.attachedToService !== true
              ? gt`Tailscale is not running on this computer.`
              : denial
        }
        control={
          <SwitchControl
            checked={served}
            disabled={
              state === null ||
              busy ||
              (!served &&
                (denial !== undefined || (tailscale === null && state.attachedToService !== true)))
            }
            onChange={(on) => void setTailscale(on)}
          />
        }
      />
    </>
  );
}

/** The T3 Connect rows. `part` splits one controller's rows over the page's two sections. */
function Connect({
  environmentId,
  part,
}: {
  readonly environmentId: EnvironmentId;
  readonly part: "reach" | "others";
}) {
  const gt = useGT();
  const m = useMessages();
  const { openScreen } = useSettingsWindowLocation();
  const loadFailed = useClerkLoadFailed();
  const controller = useCloudLinkController(environmentId);
  const { openAuthPrompt } = useT3ConnectAuthPrompt();
  const { presentationById } = useEnvironments();
  const canManage = useEnvironmentScope(environmentId, AuthRelayWriteScope);
  const [busy, setBusy] = useState(false);
  const denial = managedCapabilityDenial(
    presentationById.get(environmentId)?.serverConfig?.managedPolicy,
    "connect",
    m,
  );
  const {
    isSignedIn,
    linkState,
    managedTunnelActive: tunnel,
    publishAgentActivity: publish,
    holdWebhooksWhileOffline: hold,
    operationError,
    needsRelayConfiguration,
  } = controller;
  const change = async (next: {
    readonly managedTunnel: boolean;
    readonly publish: boolean;
    readonly holdWebhooksWhileOffline?: boolean;
  }) => {
    setBusy(true);
    await controller.reconcileCloudState(next).finally(() => setBusy(false));
  };
  const locked = !canManage || linkState.data === null || busy;
  // `isSignedIn` is undefined until Clerk loads.
  const signIn = (
    <ButtonControl onClick={openAuthPrompt}>
      <T>Sign in</T>
    </ButtonControl>
  );
  if (part === "reach") {
    const reachability = tunnel ? linkState.data?.reachability : undefined;
    const target = { managedTunnel: !tunnel, publish };
    return (
      <Row
        id="t3-connect"
        help={
          operationError ??
          linkState.error ??
          (isSignedIn === false
            ? undefined
            : reachability?.status === "unreachable"
              ? gt`On, but it can't be reached: ${{ reason: reachability.reason }}`
              : needsRelayConfiguration(target)
                ? gt`Turn it on where T3 Code runs: \`t3 connect link\`.`
                : (denial ?? gt`Your other devices reach it from anywhere.`))
        }
        control={
          loadFailed ? (
            <ButtonControl onClick={retryClerkLoad}>
              <T>Try again</T>
            </ButtonControl>
          ) : isSignedIn === false ? (
            signIn
          ) : (
            <>
              <ButtonControl disabled={isSignedIn !== true} onClick={() => openScreen("account")}>
                <T>Account</T>
              </ButtonControl>
              <SwitchControl
                checked={tunnel}
                disabled={
                  locked || needsRelayConfiguration(target) || (!tunnel && denial !== undefined)
                }
                onChange={() => void change(target)}
              />
            </>
          )
        }
      />
    );
  }
  if (isSignedIn === false) return null;
  const publishTarget = { managedTunnel: tunnel, publish: !publish };
  return (
    <>
      <Row
        id="publish-agent-activity"
        help={denial}
        control={
          <SwitchControl
            checked={publish}
            disabled={
              locked || needsRelayConfiguration(publishTarget) || (!publish && denial !== undefined)
            }
            onChange={() => void change(publishTarget)}
          />
        }
      />
      {tunnel ? (
        <Row
          id="hold-webhooks-while-offline"
          control={
            <SwitchControl
              checked={hold}
              disabled={locked}
              onChange={(holdWebhooksWhileOffline) =>
                void change({ managedTunnel: tunnel, publish, holdWebhooksWhileOffline })
              }
            />
          }
        />
      ) : null}
    </>
  );
}

function Joining({ environment }: { readonly environment: EnvironmentPresentation }) {
  const { environmentId, serverConfig } = environment;
  const update = useUpdateEnvironmentSettings(environmentId);
  const canWrite = useEnvironmentScope(environmentId, AuthAccessWriteScope);
  return (
    <Row
      id="connect-device-approval"
      control={
        <SwitchControl
          checked={serverConfig?.settings.requireConnectDeviceApproval === true}
          disabled={!canWrite}
          onChange={(requireConnectDeviceApproval) => update({ requireConnectDeviceApproval })}
        />
      }
    />
  );
}

function LocalPages({ environment }: { readonly environment: EnvironmentPresentation }) {
  const m = useMessages();
  const { environmentId, serverConfig } = environment;
  const update = useUpdateEnvironmentSettings(environmentId);
  const canWrite = useEnvironmentScope(environmentId, AuthAccessWriteScope);
  if (serverConfig?.environment.capabilities.previewTunnelSetting !== true) return null;
  const denial = managedCapabilityDenial(serverConfig.managedPolicy, "previewTunnel", m);
  return (
    <Row
      id="preview-tunnel"
      help={denial}
      control={
        <SwitchControl
          checked={allowsPreviewTunnel(serverConfig)}
          disabled={!canWrite || denial !== undefined}
          onChange={(enablePreviewTunnel) => update({ enablePreviewTunnel })}
        />
      }
    />
  );
}

function McpAddress({
  environment,
  isHere,
}: {
  readonly environment: EnvironmentPresentation;
  readonly isHere: boolean;
}) {
  const url = useMcpUrl(environment, isHere);
  const { copyToClipboard } = useCopyMcpUrl();
  if (url === null) return null;
  return (
    <Row
      id="mcp-url"
      help={url}
      control={
        <ButtonControl onClick={() => copyToClipboard(url, { url })}>
          <T>Copy</T>
        </ButtonControl>
      }
    />
  );
}

/** Agents outside T3 Code that signed in on this machine. */
function OutsideAgents({ environment }: { readonly environment: EnvironmentPresentation }) {
  const gt = useGT();
  const { environmentId, label } = environment;
  const outsideAgents = useAtomValue(machineListAtom).outsideAgents.filter(
    (agent) => agent.environmentId === environmentId,
  );
  const signOut = async (sessionId: AuthSessionId, name: string) => {
    const confirmed = await requestConfirmDialog(
      gt`Sign out ${{ name }} on ${{ machine: label }}?`,
      { variant: "destructive" },
    );
    if (confirmed !== true) return;
    await runAtomCommand(appAtomRegistry, authEnvironment.revokeClient, {
      environmentId,
      input: { sessionId },
    });
  };
  if (outsideAgents.length === 0) return null;
  return (
    <Section title={<T>Outside agents signed in</T>}>
      {outsideAgents.map(({ session, name }) => (
        <Row
          key={session.sessionId}
          name={name}
          control={
            <ButtonControl
              variant="destructive-outline"
              onClick={() => void signOut(session.sessionId, name)}
            >
              <T>Sign out</T>
            </ButtonControl>
          }
        />
      ))}
    </Section>
  );
}
