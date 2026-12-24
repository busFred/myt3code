import { useAtomValue } from "@effect/atom-react";
import { managedCapabilityDenial } from "@t3tools/client-runtime/contract-labels";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  allowsPreviewTunnel,
  AuthAccessWriteScope,
  AuthEnvironmentMaintainScope,
  AuthRelayReadScope,
  AuthRelayWriteScope,
  type AuthSessionId,
  type EnvironmentId,
} from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { hasCloudPublicConfig } from "~/cloud/publicConfig";
import { useCloudLinkController } from "~/cloud/useCloudLinkController";
import { useT3ConnectAuthPrompt } from "~/components/clerk/useT3ConnectAuthPrompt";
import { useCopyMcpUrl } from "~/components/settings/SavedEnvironmentRows";
import { requestConfirmDialog } from "~/confirmDialog";
import { useUpdateEnvironmentSettings } from "~/hooks/useSettings";
import { isLocalEnvironmentDisabled } from "~/localEnvironment";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { authEnvironment } from "~/state/auth";
import {
  type EnvironmentPresentation,
  useEnvironments,
  usePrimaryEnvironment,
} from "~/state/environments";
import { useEnvironmentScope } from "~/state/session";

import { usePrimaryMcpUrl } from "../machines/usePrimaryMcpUrl";
import { machineListAtom } from "../machines/machinesState";
import { useDesktopNetwork } from "../machines/useDesktopNetwork";
import { ButtonControl, SwitchControl } from "../ui/controls";
import { Page } from "../ui/Page";
import { Row } from "../ui/Row";
import { Section } from "../ui/Section";

export default function MachinesNetwork() {
  const primary = usePrimaryEnvironment();
  return (
    <Page id="machines-network">
      {primary === null ? (
        <Row
          name={<T>No machine here</T>}
          help={<T>This app runs no T3 Code server, so there is nothing to reach.</T>}
        />
      ) : (
        <NetworkOf environment={primary} />
      )}
      <OutsideAgents />
    </Page>
  );
}

function NetworkOf({ environment }: { readonly environment: EnvironmentPresentation }) {
  const { environmentId } = environment;
  const canReadRelay = useEnvironmentScope(environmentId, AuthRelayReadScope);
  const connect = hasCloudPublicConfig() && canReadRelay;
  const canMaintain =
    useEnvironmentScope(environmentId, AuthEnvironmentMaintainScope) &&
    window.desktopBridge !== undefined &&
    !isLocalEnvironmentDisabled();
  return (
    <>
      {canMaintain || connect ? (
        <Section id="network-reach">
          {canMaintain ? <LocalNetwork environment={environment} /> : null}
          {connect ? <Connect environmentId={environmentId} part="reach" /> : null}
        </Section>
      ) : null}
      {environment.serverConfig?.settings.requireConnectDeviceApproval !== undefined ? (
        <Section id="network-joining">
          <Joining environment={environment} />
        </Section>
      ) : null}
      <Section id="network-others">
        <LocalPages environment={environment} />
        <McpAddress environment={environment} />
        {connect ? <Connect environmentId={environmentId} part="others" /> : null}
      </Section>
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
          isSignedIn === false ? (
            signIn
          ) : (
            <SwitchControl
              checked={tunnel}
              disabled={
                locked || needsRelayConfiguration(target) || (!tunnel && denial !== undefined)
              }
              onChange={() => void change(target)}
            />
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

function McpAddress({ environment }: { readonly environment: EnvironmentPresentation }) {
  const url = usePrimaryMcpUrl(environment.entry);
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

/** Agents outside T3 Code that signed in, on every machine this app may read. */
function OutsideAgents() {
  const gt = useGT();
  const { outsideAgents } = useAtomValue(machineListAtom);
  const { presentationById } = useEnvironments();
  const signOut = async (
    environmentId: EnvironmentId,
    sessionId: AuthSessionId,
    name: string,
    machine: string,
  ) => {
    const confirmed = await requestConfirmDialog(gt`Sign out ${{ name }} on ${{ machine }}?`, {
      variant: "destructive",
    });
    if (confirmed !== true) return;
    await runAtomCommand(appAtomRegistry, authEnvironment.revokeClient, {
      environmentId,
      input: { sessionId },
    });
  };
  if (outsideAgents.length === 0) return null;
  return (
    <Section title={<T>Outside agents signed in</T>}>
      {outsideAgents.map(({ environmentId, session, name }) => {
        const machine = presentationById.get(environmentId)?.entry.target.label ?? "";
        return (
          <Row
            key={`${environmentId}:${session.sessionId}`}
            name={name}
            help={gt`On ${{ machine }}`}
            control={
              <ButtonControl
                variant="destructive-outline"
                onClick={() => void signOut(environmentId, session.sessionId, name, machine)}
              >
                <T>Sign out</T>
              </ButtonControl>
            }
          />
        );
      })}
    </Section>
  );
}
