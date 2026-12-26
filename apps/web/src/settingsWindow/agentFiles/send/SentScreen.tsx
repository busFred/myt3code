import { useAtomValue } from "@effect/atom-react";
import type { PluginUpdated } from "@t3tools/contracts/agentFiles";
import { T, useGT } from "gt-react";
import type { ReactNode } from "react";

import { Button } from "~/components/ui/button";
import { useEnvironments } from "~/state/environments";

import { useSettingsWindowLocation } from "../../location";
import { ButtonControl } from "../../ui/controls";
import { ListRow } from "../../ui/ListRow";
import { SubScreen } from "../../ui/SubScreen";
import {
  findSend,
  isOpen,
  olderThanSent,
  type OpenSend,
  openSendsStore,
  type SendMachine,
} from "./openSends";
import { CHECK_SCREEN } from "./SendRow";
import {
  leaveSend,
  reachOf,
  type SendReach,
  stopWaiting,
  tryAgain,
  updatingAtom,
  updatingKey,
} from "./sendRunner";

/** One row per machine with what it got. Leaving it stops nothing. */
export function SentScreen({ marketplace }: { readonly marketplace: string }) {
  const { page, go } = useSettingsWindowLocation();
  const send = useAtomValue(openSendsStore.atom, (sends) => findSend(sends, marketplace));
  const reaches = useReaches(send);
  const updating = useAtomValue(updatingAtom);
  const leave = () => {
    leaveSend(marketplace);
    go({ page });
  };
  if (send === undefined) {
    return <SubScreen title={<T>Send to agents</T>} help={<T>Nothing is being sent now.</T>} />;
  }
  return (
    <SentView
      send={send}
      reachOf={(machine) => reaches[machine.environmentId] ?? "off"}
      isUpdating={(machine) => updating.has(updatingKey(marketplace, machine.environmentId))}
      onTryAgain={(machine) => tryAgain(marketplace, machine.environmentId)}
      onStop={() => {
        stopWaiting(marketplace);
        go({ page });
      }}
      onCheckAgain={() => {
        leaveSend(marketplace);
        go({ page, screens: [{ name: CHECK_SCREEN, item: send.folder }] });
      }}
      onDone={leave}
    />
  );
}

function SentView({
  send,
  reachOf: reachOfMachine,
  isUpdating,
  onTryAgain,
  onStop,
  onCheckAgain,
  onDone,
}: {
  readonly send: OpenSend;
  readonly reachOf: (machine: SendMachine) => SendReach;
  readonly isUpdating: (machine: SendMachine) => boolean;
  readonly onTryAgain: (machine: SendMachine) => void;
  readonly onStop: () => void;
  readonly onCheckAgain: () => void;
  readonly onDone: () => void;
}) {
  const gt = useGT();
  const machineText = useMachineText();
  const { phase, host, error, plugins } = send;
  const sentAs = plugins
    .map(({ name, version }) => (version === null ? name : `${name} ${version}`))
    .join(", ");
  const statusLabel = (state: "done" | "failed" | "waiting" | "busy") =>
    state === "done"
      ? gt`Done`
      : state === "failed"
        ? gt`Failed`
        : state === "busy"
          ? gt`Working on it`
          : gt`Waiting`;
  return (
    <SubScreen
      title={
        phase === "refused" ? <T>Not sent</T> : phase === "sending" ? <T>Sending…</T> : <T>Sent</T>
      }
      footer={
        <>
          {phase === "refused" ? (
            <Button size="sm" onClick={onCheckAgain}>
              <T>Check again</T>
            </Button>
          ) : null}
          <ButtonControl onClick={onDone}>
            {phase === "sending" ? <T>Close</T> : <T>Done</T>}
          </ButtonControl>
          {isOpen(send) && (phase !== "sending" || error !== null) ? (
            <ButtonControl onClick={onStop}>
              <T>Stop waiting</T>
            </ButtonControl>
          ) : null}
        </>
      }
    >
      <div className="mt-2" aria-live="polite">
        <ListRow
          name={host}
          dot={{
            on: phase === "pushed",
            busy: phase === "sending",
            label: statusLabel(
              phase === "pushed" ? "done" : phase === "sending" ? "busy" : "failed",
            ),
          }}
          detail={
            phase === "pushed" ? (
              sentAs === "" ? (
                gt`Pushed`
              ) : (
                gt`Pushed as ${{ versions: sentAs }}`
              )
            ) : phase === "sending" ? (
              error === null ? (
                gt`Pushing`
              ) : (
                gt`Not known yet whether it was sent. ${{ reason: error }}`
              )
            ) : (
              <Failure>{error}</Failure>
            )
          }
        />
        {send.machines.map((machine) => {
          const busy = isUpdating(machine);
          const { state } = machine;
          // Of a refused send, what an earlier one pushed and this machine did not have yet.
          const isOwed = phase === "refused" && machine.plugins.length > 0;
          const isAsked = phase === "pushed" || isOwed;
          const isFailed = isAsked && state === "failed" && !busy;
          const text = machineText(send, machine, reachOfMachine(machine), busy);
          return (
            <ListRow
              key={machine.environmentId}
              name={machine.label}
              dot={{
                on:
                  isAsked &&
                  state === "done" &&
                  machine.updated.some(({ claude }) => claude !== "missing"),
                busy: isAsked && busy,
                label: statusLabel(!isAsked ? "waiting" : busy ? "busy" : state),
              }}
              detail={
                <span className="inline-flex flex-wrap items-center justify-end gap-x-2 gap-y-1">
                  {isOwed ? gt`From an earlier send:` : null}{" "}
                  {!isAsked ? (
                    phase === "refused" ? (
                      gt`Not updated`
                    ) : (
                      gt`Waiting`
                    )
                  ) : isFailed ? (
                    <Failure>{text}</Failure>
                  ) : (
                    text
                  )}
                  {isFailed ? (
                    <Button size="xs" variant="outline" onClick={() => onTryAgain(machine)}>
                      <T>Try again</T>
                    </Button>
                  ) : null}
                </span>
              }
            />
          );
        })}
      </div>
      {phase === "pushed" && send.machines.length > 0 ? (
        <p className="mt-3 text-sm text-muted-foreground">
          <T>
            No thread is notified or started. Threads use the new version the next time they load
            the skill after a short pause.
          </T>
        </p>
      ) : null}
    </SubScreen>
  );
}

function Failure({ children }: { readonly children: ReactNode }) {
  return <span className="text-destructive-foreground">{children}</span>;
}

function useReaches(send: OpenSend | undefined): Readonly<Record<string, SendReach>> {
  const { presentationById } = useEnvironments();
  return Object.fromEntries(
    (send?.machines ?? []).map(({ environmentId }) => [
      environmentId,
      reachOf(presentationById.get(environmentId)),
    ]),
  );
}

/** What a machine got, or what it waits for. */
function useMachineText() {
  const gt = useGT();
  return (
    send: OpenSend,
    { state, updated, detail }: SendMachine,
    reach: SendReach,
    isUpdating: boolean,
  ): string => {
    if (isUpdating) return gt`Updating`;
    const here = updated.filter(({ claude, codex }) => claude !== "missing" || codex !== "missing");
    const some = (field: "claude" | "codex", value: string) =>
      here.some((plugin: PluginUpdated) => plugin[field] === value);
    if (state === "waiting") {
      if (reach === "off") return gt`Off. Updates when it is back.`;
      if (reach === "outdated") return gt`Update T3 Code there first. Then it updates by itself.`;
      return some("codex", "busy")
        ? gt`Claude updated. Codex's copy is open in a program, so it follows later.`
        : gt`Waiting`;
    }
    const why = detail === null ? "" : ` ${detail}`;
    if (state === "failed") {
      if (updated.length === 0) return detail ?? gt`Failed`;
      if (some("claude", "failed")) return `${gt`Claude not updated.`}${why}`;
      const old = here.find((plugin) => olderThanSent(send, plugin) !== null);
      if (old !== undefined) {
        return gt`Claude still gets ${{ name: old.name }} ${{ version: old.version ?? "" }}. Try again in a minute.`;
      }
      return `${gt`Claude updated. Codex's copy was not.`}${why}`;
    }
    if (here.length === 0) return gt`Not installed here`;
    if (some("codex", "edited")) {
      return gt`Claude updated. Codex's copy was changed by hand, so it was left alone.`;
    }
    return here.every(({ codex }) => codex === "missing")
      ? gt`Claude updated, no Codex copy here`
      : gt`Claude and Codex updated`;
  };
}
