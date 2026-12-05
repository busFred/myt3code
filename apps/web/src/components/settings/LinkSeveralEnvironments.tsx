import {
  linkBatchBlockLabel,
  linkBatchCandidates,
  linkBatchFailureLabel,
  type LinkBatchOutcome,
  linkBatchSummary,
  linkListState,
  runLinkBatch,
} from "@t3tools/client-runtime/link-batch";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { AppInviteOutcome } from "@t3tools/client-runtime/app-invite";
import {
  AuthAccessWriteScope,
  type AuthMcpClientAccess,
  AuthSettingsWriteScope,
  type EnvironmentId,
} from "@t3tools/contracts";
import * as Result from "effect/Result";
import { T, useGT, useLocale, useMessages, plural, part, n } from "gt-react";
import { useId, useRef, useState } from "react";

import { useEnvironments } from "~/state/environments";
import { mintPairingCodeOn } from "~/state/peerPairingCode";
import { inviteDesktopAppTo } from "~/state/peerLinkSessions";
import {
  canTurnOnLinks,
  ensureLinkedEnvironmentsOn,
  peerLinkEnvironment,
  useLinkableMachines,
  useLinkBackOffers,
} from "~/state/peerLinks";
import { useEnvironmentQuery } from "~/state/query";
import { useEnvironmentsWithScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { LinkAccessPicker } from "./LinkAccessPicker";
import { LinkExpiryPicker } from "./LinkExpiryMenu";
import { linkLifetime, type RenewLifetimeId } from "./sessionLifetime.logic";

const NO_MACHINES: ReadonlySet<EnvironmentId> = new Set();
const NO_OUTCOMES: ReadonlyMap<EnvironmentId, LinkBatchOutcome> = new Map();
const NO_INVITES: ReadonlyMap<EnvironmentId, AppInviteOutcome> = new Map();

export function LinkSeveralEnvironmentsAction({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="xs" variant="outline" onClick={() => setOpen(true)}>
        <T>Link several…</T>
      </Button>
      <LinkSeveralEnvironmentsDialog
        environmentId={environmentId}
        open={open}
        onOpenChange={setOpen}
      />
    </>
  );
}

/**
 * Links the machines this app already reaches in one go. Each pairing code is
 * minted on its machine and passed straight to the linking environment; none
 * is ever held in state, shown, or logged.
 */
export function LinkSeveralEnvironmentsDialog({
  environmentId,
  open,
  onOpenChange,
  preset,
  presetOnly = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** Machines picked before the dialog opened. Those a batch cannot link stay unticked. */
  readonly preset?: ReadonlyArray<EnvironmentId>;
  /** Lists only the `preset` machines: they were picked for this link, not as a suggestion. */
  readonly presetOnly?: boolean;
}) {
  const gt = useGT();
  const locale = useLocale();
  const m = useMessages();
  const formId = useId();
  const { environments } = useEnvironments();
  const sourceLabel = environments.find(
    (environment) => environment.environmentId === environmentId,
  )?.label;
  const known = useLinkableMachines(environmentId, open);
  const machines =
    presetOnly && preset !== undefined
      ? known.filter((machine) => preset.includes(machine.environmentId))
      : known;
  // The same shared list `useLinkableMachines` reads `linked` from.
  const links = useEnvironmentQuery(
    open ? peerLinkEnvironment.list({ environmentId, input: {} }) : null,
  );
  const linksState = linkListState(links);
  const writable = useEnvironmentsWithScope(machines, AuthAccessWriteScope);
  const [selected, setSelected] = useState<ReadonlySet<EnvironmentId>>(() => new Set(preset));
  const [access, setAccess] = useState<AuthMcpClientAccess>("approval-required");
  const [outcomes, setOutcomes] = useState(NO_OUTCOMES);
  const [linking, setLinking] = useState(NO_MACHINES);
  const [lifetimeId, setLifetimeId] = useState<RenewLifetimeId>("30-days");
  const [alsoInvite, setAlsoInvite] = useState(false);
  const [invites, setInvites] = useState(NO_INVITES);
  // Machines whose server kept the default lifetime, being too old for the one picked.
  const [dropped, setDropped] = useState(NO_MACHINES);
  const settingsWritable = useEnvironmentsWithScope(environments, AuthSettingsWriteScope);
  // Enter then a click can both run before a re-render; this guard is synchronous.
  const inFlight = useRef(false);
  // The failure cause holds the request, and with it the code; keep it out of the console.
  const quiet = { reportFailure: false, reportDefect: false };
  const link = useAtomCommand(peerLinkEnvironment.linkInBatch, {
    label: "link several environments",
    ...quiet,
  });
  // Each machine links back once, so each refreshes its own list.
  const linkOn = useAtomCommand(peerLinkEnvironment.link, {
    label: "link environment back",
    ...quiet,
  });
  const [alsoLinkBack, setAlsoLinkBack] = useState(false);
  const candidates = linkBatchCandidates(machines, writable, linksState);
  const selectable = candidates.flatMap(({ machine, blocked }) =>
    blocked === null && outcomes.get(machine.environmentId)?.kind !== "linked" ? [machine] : [],
  );
  const chosen = selectable.filter((machine) => selected.has(machine.environmentId));
  const linkBack = useLinkBackOffers(
    environmentId,
    selectable.map((machine) => machine.environmentId),
    open,
  );
  const canLinkBack = (machine: { readonly environmentId: EnvironmentId }) =>
    linkBack.offerFor(machine.environmentId).kind === "offered";
  const backOffered = linkBack.source !== null && selectable.some(canLinkBack);
  const oneWayOnly = chosen.filter((machine) => !canLinkBack(machine)).length;
  const busy = linking.size > 0;
  const summary = linkBatchSummary(outcomes);
  const backFailed = [...outcomes.values()].filter(
    (outcome) => outcome.kind === "linked" && outcome.back?.kind === "failed",
  ).length;
  const invitesApps = alsoLinkBack && alsoInvite && access === "full-access";
  const invited = [...invites.values()].filter((outcome) => outcome.kind === "invited").length;
  const inviteFailed = invites.size - invited;
  // Both ends of each link need Linked environments on: the source to hold it, a machine to accept it.
  const turnsOn = [{ environmentId, label: sourceLabel ?? "" }, ...chosen].flatMap((machine) =>
    canTurnOnLinks(
      environments.find((environment) => environment.environmentId === machine.environmentId)
        ?.serverConfig,
      settingsWritable.has(machine.environmentId),
    )
      ? [machine.label]
      : [],
  );
  // Picked on the map, but only another machine's link names them: this app has no session there.
  const unlisted = (preset ?? []).filter(
    (id) => !candidates.some(({ machine }) => machine.environmentId === id),
  ).length;

  const handleOpenChange = (next: boolean) => {
    onOpenChange(next);
    if (!next) {
      setSelected(NO_MACHINES);
      setOutcomes(NO_OUTCOMES);
      setAccess("approval-required");
      setAlsoLinkBack(false);
      setLifetimeId("30-days");
      setAlsoInvite(false);
      setInvites(NO_INVITES);
      setDropped(NO_MACHINES);
    }
  };
  const toggle = (id: EnvironmentId, checked: boolean) =>
    setSelected((current) => {
      const next = new Set(current);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  const submit = async () => {
    if (inFlight.current || chosen.length === 0) return;
    inFlight.current = true;
    setLinking(new Set(chosen.map((machine) => machine.environmentId)));
    await ensureLinkedEnvironmentsOn(environmentId);
    const lifetime = linkLifetime(lifetimeId);
    const results = await runLinkBatch({
      machines: chosen,
      access,
      // Each code is minted on the machine being linked to, which must accept links first.
      mint: async (id, level) => {
        await ensureLinkedEnvironmentsOn(id);
        return mintPairingCodeOn(id, level, lifetime, (old) =>
          setDropped((current) => new Set(current).add(old)),
        );
      },
      link: async (input) => {
        const result = await link({ environmentId, input });
        return result._tag === "Success"
          ? Result.succeed(result.value)
          : Result.fail(squashAtomCommandFailure(result));
      },
      ...(alsoLinkBack && linkBack.source !== null
        ? {
            back: {
              source: linkBack.source,
              targets: new Set(chosen.filter(canLinkBack).map((machine) => machine.environmentId)),
              link: async (targetId, input) => {
                const result = await linkOn({ environmentId: targetId, input });
                if (result._tag !== "Success") return Result.fail(squashAtomCommandFailure(result));
                const target = chosen.find((machine) => machine.environmentId === targetId);
                if (invitesApps && linkBack.source !== null && target !== undefined) {
                  const outcome = await inviteDesktopAppTo({
                    host: {
                      environmentId,
                      label: sourceLabel ?? "",
                      urls: linkBack.source.urls,
                    },
                    app: { environmentId: targetId, label: target.label },
                    appLinkAccess: access,
                    lifetime,
                    codeLabel: gt`App for ${{ label: target.label }}`,
                  });
                  setInvites((current) => new Map(current).set(targetId, outcome));
                }
                return Result.succeed(result.value);
              },
            },
          }
        : {}),
      refreshLinks: links.refresh,
      onOutcome: (id, outcome) => {
        setOutcomes((current) => new Map(current).set(id, outcome));
        setLinking((current) => {
          const next = new Set(current);
          next.delete(id);
          return next;
        });
      },
    });
    inFlight.current = false;
    setLinking(NO_MACHINES);
    // What failed stays picked, so linking again retries only those.
    setSelected(new Set(linkBatchSummary(results).failed));
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && busy) return;
        handleOpenChange(next);
      }}
    >
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            {sourceLabel === undefined
              ? gt`Link several environments`
              : gt`Link several machines from ${{ source: sourceLabel }}`}
          </DialogTitle>
          <DialogDescription>
            <T>
              Agents here can then launch, message and wait on threads on each machine you pick.
              Each appears under Authorized clients in that machine's Sharing & access, where it can
              be revoked.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form
            id={formId}
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            {candidates.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                {presetOnly ? (
                  <T>This app is not connected to any of the machines you picked.</T>
                ) : (
                  <T>This app knows no other machines. Add them under Environments first.</T>
                )}
              </p>
            ) : (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-foreground">
                    <T>Machines</T>
                  </span>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost-muted"
                    disabled={busy || selectable.length === 0}
                    onClick={() =>
                      setSelected(
                        chosen.length === selectable.length
                          ? NO_MACHINES
                          : new Set(selectable.map((machine) => machine.environmentId)),
                      )
                    }
                  >
                    {chosen.length === selectable.length && selectable.length > 0
                      ? gt`Select none`
                      : gt`Select all`}
                  </Button>
                </div>
                {linksState === "loaded" ? null : (
                  <div
                    role="status"
                    className="flex items-center justify-between gap-2 text-xs text-muted-foreground"
                  >
                    {linksState === "loading" ? (
                      <T>Checking which machines are already linked…</T>
                    ) : (
                      <>
                        <span className="text-destructive">
                          {gt`Could not check which machines are already linked, so none can be picked: ${{ error: links.error ?? "" }}`}
                        </span>
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          disabled={links.isPending}
                          onClick={links.refresh}
                        >
                          <T>Retry</T>
                        </Button>
                      </>
                    )}
                  </div>
                )}
                <ul className="max-h-72 divide-y overflow-y-auto rounded-lg border">
                  {candidates.map(({ machine, blocked }) => {
                    const id = machine.environmentId;
                    const outcome = outcomes.get(id);
                    const available = blocked === null && outcome?.kind !== "linked";
                    const back = outcome?.kind === "linked" ? outcome.back : undefined;
                    const status = linking.has(id)
                      ? gt`Linking…`
                      : outcome?.kind === "linked"
                        ? back?.kind === "linked"
                          ? gt({
                              context:
                                "status of a machine that was just linked in both directions",
                            })`Linked both ways`
                          : back?.kind === "failed"
                            ? gt({
                                context:
                                  "status of a machine: the link to it was made, the link back from it failed",
                              })`Linked one way`
                            : gt({ context: "status of a machine that was just linked" })`Linked`
                        : outcome?.kind === "failed"
                          ? linkBatchFailureLabel(outcome.failure, m)
                          : blocked === null
                            ? null
                            : linkBatchBlockLabel(blocked, m);
                    return (
                      <li key={id}>
                        <label className="flex cursor-pointer items-center gap-2.5 px-3 py-2 text-sm has-data-disabled:cursor-default">
                          <Checkbox
                            checked={available && selected.has(id)}
                            disabled={busy || !available}
                            onCheckedChange={(checked) => toggle(id, checked)}
                          />
                          <EnvironmentMachineIcon
                            kind={machine.machine}
                            className="size-4 shrink-0 text-muted-foreground"
                          />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate font-medium">{machine.label}</span>
                            {outcome?.kind === "failed" && outcome.detail !== null ? (
                              <span className="block text-xs text-destructive">
                                {outcome.detail}
                              </span>
                            ) : null}
                            {back?.kind === "failed" ? (
                              <span className="block text-xs text-destructive">
                                {gt`Could not link back: ${{ reason: back.detail ?? linkBatchFailureLabel(back.failure, m) }}`}
                              </span>
                            ) : null}
                          </span>
                          {status === null ? null : (
                            <span
                              className={
                                outcome?.kind === "failed" || back?.kind === "failed"
                                  ? "shrink-0 text-xs text-destructive"
                                  : "shrink-0 text-xs text-muted-foreground"
                              }
                            >
                              {status}
                            </span>
                          )}
                        </label>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
            {unlisted > 0 ? (
              <p className="text-xs text-muted-foreground">
                {gt`${plural(
                  { count: unlisted },
                  {
                    one: part`${n} machine needs a pairing code, so it is not listed.`,
                    other: part`${n} machines need a pairing code, so they are not listed.`,
                  },
                )}`}
              </p>
            ) : null}
            {outcomes.size > 0 && !busy ? (
              <p role="status" className="text-xs text-muted-foreground">
                {summary.failed.length === 0
                  ? gt`${plural(
                      { linked: summary.linked },
                      {
                        one: part`Linked ${n} machine.`,
                        other: part`Linked ${n} machines.`,
                      },
                    )}`
                  : gt`Linked ${{ linked: summary.linked }} of ${{ total: outcomes.size }}. The ones that failed stay selected, so you can try them again.`}
                {backFailed > 0
                  ? ` ${gt`${plural(
                      { count: backFailed },
                      {
                        one: part`${n} machine could not link back.`,
                        other: part`${n} machines could not link back.`,
                      },
                    )}`}`
                  : null}
                {invited > 0
                  ? ` ${gt`${plural({ count: invited }, { one: part`Invited ${{ count: invited }} desktop app.`, other: part`Invited ${{ count: invited }} desktop apps.` })}`}`
                  : null}
                {inviteFailed > 0
                  ? ` ${gt`${plural({ count: inviteFailed }, { one: part`${{ count: inviteFailed }} desktop app could not be invited.`, other: part`${{ count: inviteFailed }} desktop apps could not be invited.` })}`}`
                  : null}
                {dropped.size > 0
                  ? ` ${gt`${plural({ count: dropped.size }, { one: part`${{ count: dropped.size }} machine runs an older T3 Code that ignored the expiry, so its link lasts the default 30 days.`, other: part`${{ count: dropped.size }} machines run an older T3 Code that ignored the expiry, so their links last the default 30 days.` })}`}`
                  : null}
              </p>
            ) : null}
            <LinkAccessPicker value={access} onChange={setAccess} disabled={busy} />
            <LinkExpiryPicker value={lifetimeId} onChange={setLifetimeId} disabled={busy} />
            {turnsOn.length > 0 || (backOffered && sourceLabel !== undefined) ? (
              <div className="space-y-3 rounded-lg border p-3">
                <p className="text-xs font-medium text-foreground">{gt`Both ways`}</p>
                {backOffered && sourceLabel !== undefined ? (
                  <label className="flex cursor-pointer items-start gap-2.5 text-sm has-data-disabled:cursor-default">
                    <Checkbox
                      checked={alsoLinkBack}
                      disabled={busy}
                      onCheckedChange={setAlsoLinkBack}
                    />
                    <span className="min-w-0 space-y-0.5">
                      <span className="block font-medium text-foreground">
                        {gt`Also link each machine back to ${{ source: sourceLabel }}`}
                      </span>
                      <span className="block text-xs text-muted-foreground">
                        {gt`Agents there can then work on ${{ source: sourceLabel }} too.`}
                        {alsoLinkBack && oneWayOnly > 0
                          ? ` ${gt`${plural(
                              { count: oneWayOnly },
                              {
                                one: part`${n} machine stays one-way.`,
                                other: part`${n} machines stay one-way.`,
                              },
                            )}`}`
                          : null}
                      </span>
                    </span>
                  </label>
                ) : null}
                {backOffered &&
                alsoLinkBack &&
                access === "full-access" &&
                sourceLabel !== undefined ? (
                  <label className="flex cursor-pointer items-start gap-2.5 text-sm has-data-disabled:cursor-default">
                    <Checkbox
                      checked={alsoInvite}
                      disabled={busy}
                      onCheckedChange={setAlsoInvite}
                    />
                    <span className="min-w-0 space-y-0.5">
                      <span className="block font-medium text-foreground">
                        {gt`Invite each machine's desktop app`}
                      </span>
                      <span className="block text-xs text-muted-foreground">
                        {gt`Each adds ${{ source: sourceLabel }} to its environments within a day.`}
                      </span>
                    </span>
                  </label>
                ) : null}
                {turnsOn.length > 0 ? (
                  <p className="text-xs text-muted-foreground">
                    {gt`Turns on Linked environments on ${{ label: new Intl.ListFormat(locale, { type: "conjunction" }).format(turnsOn) }}.`}
                  </p>
                ) : null}
              </div>
            ) : null}
          </form>
        </DialogPanel>
        <DialogFooter variant="bare">
          <DialogClose disabled={busy} render={<Button variant="outline" type="button" />}>
            {outcomes.size > 0 ? gt`Done` : gt`Cancel`}
          </DialogClose>
          {outcomes.size > 0 && !busy && chosen.length === 0 ? null : (
            <Button form={formId} type="submit" disabled={busy || chosen.length === 0}>
              {busy
                ? gt`Linking…`
                : gt`${plural(
                    { count: chosen.length },
                    {
                      one: part`Link ${n} machine`,
                      other: part`Link ${n} machines`,
                    },
                  )}`}
            </Button>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
