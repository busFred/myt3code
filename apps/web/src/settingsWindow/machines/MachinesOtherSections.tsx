import { useAuth } from "@clerk/react";
import { T, useGT, useMessages, Var } from "gt-react";
import { useState } from "react";

import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";

import { useT3ConnectAuthPrompt } from "~/components/clerk/useT3ConnectAuthPrompt";
import { hasCloudPublicConfig } from "~/cloud/publicConfig";
import { useDesktopCliCommand } from "~/components/settings/CliCommandSettingsRow";
import {
  applyWslEnableSelection,
  isWslSettingsRowVisible,
} from "~/components/settings/ConnectionsSettings.logic";
import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import { requestConfirmDialog } from "~/confirmDialog";
import { useUpdateEnvironmentSettings } from "~/hooks/useSettings";
import { isLocalEnvironmentDisabled } from "~/localEnvironment";
import { useEnvironments, usePrimaryEnvironment } from "~/state/environments";
import { desktopWslAccessStateAtom, refreshDesktopWslState } from "~/state/desktopWslState";
import { useEnvironmentQuery } from "~/state/query";
import { useEnvironmentScope } from "~/state/session";

import { useSettingsWindowLocation } from "../location";
import { ButtonControl, SelectControl, SwitchControl } from "../ui/controls";
import { Row } from "../ui/Row";
import { Section } from "../ui/Section";

export function MachinesOtherSections() {
  const { openScreen } = useSettingsWindowLocation();
  const { environments } = useEnvironments();
  return (
    <>
      {window.desktopBridge === undefined ? null : (
        <Section id="machines-this-computer" ofOneMachine>
          <RunAgentsHere />
          <WslRows />
          <CliCommand />
        </Section>
      )}
      {environments.length < 2 ? null : (
        <Section id="machines-together">
          <Row
            id="load-balancing"
            control={
              <ButtonControl onClick={() => openScreen("share-work")}>
                <T>Set up</T>
              </ButtonControl>
            }
          />
        </Section>
      )}
      <Section id="machines-other-people">
        {hasCloudPublicConfig() ? <GuestLinksOrSignIn /> : <GuestLinks />}
      </Section>
    </>
  );
}

function useFailureToast() {
  const m = useMessages();
  const gt = useGT();
  return (title: string, error: unknown) =>
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title,
        description:
          error instanceof Error
            ? (thrownErrorMessage(error, m) ?? error.message)
            : gt`Something went wrong.`,
      }),
    );
}

function RunAgentsHere() {
  const gt = useGT();
  const failed = useFailureToast();
  const setEnabled = window.desktopBridge?.setLocalEnvironmentEnabled;
  // A sync IPC read; the setting only changes across a relaunch.
  const [enabled] = useState(() => !isLocalEnvironmentDisabled());
  const [busy, setBusy] = useState(false);
  if (setEnabled === undefined) return null;
  const change = async () => {
    const confirmed = await requestConfirmDialog(
      enabled
        ? gt`Stop running agents on this computer?
T3 Code restarts. Agents and terminals here stop, and other devices can no longer connect to it. Your projects and sessions stay.`
        : gt`Run agents on this computer?
T3 Code restarts.`,
      { variant: enabled ? "destructive" : "default" },
    );
    if (confirmed !== true) return;
    setBusy(true);
    await setEnabled(!enabled).catch((error: unknown) => {
      setBusy(false);
      failed(gt`Could not change it`, error);
    });
  };
  return (
    <Row
      id="local-environment"
      control={<SwitchControl checked={enabled} disabled={busy} onChange={() => void change()} />}
    />
  );
}

const DEFAULT_DISTRO = "default";

function WslRows() {
  const gt = useGT();
  const failed = useFailureToast();
  const bridge = window.desktopBridge;
  const { data: state, error } = useEnvironmentQuery(
    bridge === undefined ? null : desktopWslAccessStateAtom,
    useMessages(),
  );
  const [busy, setBusy] = useState(false);
  if (bridge === undefined || !isWslSettingsRowVisible({ state: state ?? null, error }))
    return null;
  if (state == null) {
    return (
      <Row
        id="wsl-backend"
        help={error}
        control={
          <ButtonControl onClick={refreshDesktopWslState}>
            <T>Try again</T>
          </ButtonControl>
        }
      />
    );
  }
  const change = async (question: string, run: () => Promise<unknown>) => {
    if ((await requestConfirmDialog(question)) !== true) return;
    setBusy(true);
    await run().catch((cause: unknown) => failed(gt`Could not change WSL`, cause));
    refreshDesktopWslState();
    setBusy(false);
  };
  const on = state.enabled || state.wslOnly;
  return (
    <>
      <Row
        id="wsl-backend"
        help={
          !state.available
            ? gt`WSL is not there now, so Windows runs instead.`
            : (state.preflightError ?? undefined)
        }
        control={
          <SwitchControl
            checked={on}
            disabled={busy || (!on && !state.available)}
            onChange={(next) =>
              void change(
                next
                  ? gt`Also run agents in WSL?
It runs next to Windows. Your projects stay where they are.`
                  : gt`Stop running agents in WSL?
Sessions working there are interrupted.${{ restart: state.wslOnly ? gt` T3 Code restarts on Windows.` : "" }}`,
                async () => {
                  if (next) {
                    await applyWslEnableSelection({
                      bridge,
                      mode: "both",
                      nextDistro: state.distro,
                      persistedDistro: state.distro,
                    });
                    return;
                  }
                  await bridge.setWslBackendEnabled(false);
                  if (state.wslOnly) await bridge.setWslOnly(false);
                },
              )
            }
          />
        }
      />
      {on && state.available ? (
        <>
          <Row
            indent
            name={<T>Which Linux</T>}
            control={
              <SelectControl
                value={state.distro ?? DEFAULT_DISTRO}
                disabled={busy}
                options={[
                  { value: DEFAULT_DISTRO, label: gt`The default one` },
                  ...state.distros.map(({ name }) => ({ value: name, label: name })),
                ]}
                onChange={(name) =>
                  void change(
                    gt`Use another Linux?
Sessions working in the current one are interrupted.`,
                    () => bridge.setWslDistro(name === DEFAULT_DISTRO ? null : name),
                  )
                }
              />
            }
          />
          <Row
            indent
            name={<T>Only WSL</T>}
            help={<T>Windows itself then runs no agents. T3 Code restarts.</T>}
            control={
              <SwitchControl
                checked={state.wslOnly}
                disabled={busy}
                onChange={(next) =>
                  void change(
                    next
                      ? gt`Run agents only in WSL?
T3 Code restarts.`
                      : gt`Run agents on Windows again too?
T3 Code restarts.`,
                    () => bridge.setWslOnly(next),
                  )
                }
              />
            }
          />
        </>
      ) : null}
    </>
  );
}

function CliCommand() {
  const { state, busy, run } = useDesktopCliCommand();
  if (!state?.supported) return null;
  const installed = state.installedPath !== null;
  return (
    <Row
      id="cli-command"
      help={
        state.shadowedBy ? (
          <T>
            Another t3 at <Var>{state.shadowedBy}</Var> runs first. Remove it to use this one.
          </T>
        ) : installed && !state.onPath && state.pathSetup?.added !== true ? (
          <T>
            Installed at <Var>{state.installedPath}</Var>, which your terminal does not look in yet.
          </T>
        ) : undefined
      }
      control={
        <>
          {state.pathSetup && !state.pathSetup.added ? (
            <ButtonControl disabled={busy} onClick={() => run("addToPath")}>
              <T>Add to PATH</T>
            </ButtonControl>
          ) : null}
          <ButtonControl
            disabled={busy || (!installed && Boolean(state.shadowedBy))}
            onClick={() => run(installed ? "uninstall" : "install")}
          >
            {installed ? <T>Remove</T> : <T>Install</T>}
          </ButtonControl>
        </>
      }
    />
  );
}

/** Guests arrive through T3 Connect, so signed out the row offers that first. */
function GuestLinksOrSignIn() {
  const { isSignedIn } = useAuth();
  const { openAuthPrompt } = useT3ConnectAuthPrompt();
  // `isSignedIn` is undefined until Clerk loads.
  if (isSignedIn !== false) return <GuestLinks />;
  return (
    <Row
      id="guest-links"
      help={<T>Needs a T3 Connect sign-in.</T>}
      control={
        <ButtonControl onClick={openAuthPrompt}>
          <T>Sign in</T>
        </ButtonControl>
      }
    />
  );
}

function GuestLinks() {
  const primary = usePrimaryEnvironment();
  const environmentId = primary?.environmentId ?? null;
  const update = useUpdateEnvironmentSettings(environmentId);
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  if (primary === null) return null;
  return (
    <Row
      id="guest-links"
      control={
        <SwitchControl
          checked={primary.serverConfig?.settings.guestSharingEnabled === true}
          disabled={!canWrite}
          onChange={(guestSharingEnabled) => update({ guestSharingEnabled })}
        />
      }
    />
  );
}
