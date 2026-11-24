import { useAtomValue } from "@effect/atom-react";
import {
  linkBackBlockLabel,
  linkBatchFailureLabel,
  linkWithMintedCode,
} from "@t3tools/client-runtime/link-batch";
import {
  ANOTHER_ADDRESS,
  type LinkPairingInput,
  linkPairing,
  staleLinkChoices,
  linkRequestFailureMessage,
} from "@t3tools/client-runtime/link-request";
import { AuthAccessWriteScope, type AuthMcpClientAccess } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PeerLinkSummary } from "@t3tools/contracts/peerLink";
import {
  isAtomCommandInterrupted,
  atomCommandFailureMessage,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { peerLinkHealth, type PeerLinkHealth } from "@t3tools/client-runtime/state/peerLinks";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import type { BothWaysOutcome, BothWaysStep } from "@t3tools/client-runtime/link-both-ways";
import { PlusIcon } from "lucide-react";
import { getMessages, T, useGT, useMessages, Var, plural, part } from "gt-react";
import { type ReactNode, useId, useRef, useState } from "react";
import { textDirection } from "../../textDirection";

import { requestConfirmDialog } from "~/confirmDialog";
import { useEnvironment, useEnvironments } from "~/state/environments";
import { refreshLinkExpiries, renewLinksBothWays } from "~/state/bothWays";
import { mintPairingCodeOn } from "~/state/peerPairingCode";
import {
  peerLinkEnvironment,
  useLinkableMachines,
  useLinkBackOffers,
  useLinkThroughRoutes,
} from "~/state/peerLinks";
import { useEnvironmentQuery } from "~/state/query";
import {
  useEnvironmentScope,
  useEnvironmentScopeDenied,
  usePreparedConnection,
} from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { accessConfig } from "../auth/ConnectAgentSurface";
import { ConnectionStatusDot } from "../ConnectionStatusDot";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { ITEM_ROW_CLASSNAME, ITEM_ROW_INNER_CLASSNAME } from "./itemRows";
import { LinkAccessPicker } from "./LinkAccessPicker";
import { BothWaysOption, BothWaysResults, useBothWaysRunner } from "./BothWays";
import { LinkAddressWarning, LinkMachineSelect, LinkPairingWait } from "./LinkMachineSelect";
import {
  DEFAULT_LIFETIME_CHOICE,
  describeLifetime,
  type LifetimeChoice,
  RENEW_LIFETIMES,
  type RenewLifetimeId,
  isLifetimeChoiceValid,
  renewFailedSteps,
  summarizeBothWays,
} from "./sessionLifetime.logic";
import { linkDirection } from "./linkedEnvironments.logic";
import { LinkSeveralEnvironmentsAction } from "./LinkSeveralEnvironments";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useLiveRefresh } from "../../hooks/useLiveRefresh";

import { useNowMinute } from "../../hooks/useNowMinute";
import { useSearchableSetting } from "./settingsSearch";

// Console log labels for the atom commands.
const UNLINK_COMMAND_LABEL = "unlink environment";
const LINK_COMMAND_LABEL = "link environment";

const failureToast = (title: string, description: string, fullDescription?: boolean) =>
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title,
      description,
      ...(fullDescription ? { data: { fullDescription } } : {}),
    }),
  );

// A PeerLinkError is the linking server's advice, such as how to turn linking on at the peer:
// it is shown whole, since the part a user needs to act on can come last.
const linkFailureToast = (title: string, failure: unknown, message: string) =>
  failureToast(
    title,
    message,
    typeof failure === "object" &&
      failure !== null &&
      "_tag" in failure &&
      failure._tag === "PeerLinkError",
  );

export function LinkedEnvironmentsSettings({
  environmentId,
  environmentLabel,
  isSearchTarget,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string | null;
  readonly isSearchTarget: boolean;
}) {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const links = useEnvironmentQuery(
    peerLinkEnvironment.list({ environmentId, input: {} }),
    useMessages(),
  );
  // Links made outside this client bump nothing the shared list reads, so showing the panel
  // asks again. Listing probes every linked environment, too costly for a timer nobody asked for.
  // A list still loading counts as read now, so the next return to the window asks again.
  useLiveRefresh(
    () => {
      if (!links.isPending) links.refresh();
    },
    {
      key: `linked-environments:${environmentId}`,
      intervalMs: null,
      refreshOnShow: true,
    },
  );
  const canLink = useAtomValue(peerLinkEnvironment.link.permissionAtom(environmentId));
  const search = searchableSetting("linked-environments");
  // A batch needs at least two other machines this app has saved.
  const otherMachines = useEnvironments().environments.length - 1;
  return (
    <SettingsSection
      {...(isSearchTarget ? { id: search.id } : {})}
      title={
        environmentLabel === null ? (
          search.title
        ) : (
          <>
            {search.title}
            {" · "}
            <span dir={textDirection(environmentLabel)}>{environmentLabel}</span>
          </>
        )
      }
      headerAction={
        canLink ? (
          <div className="flex items-center gap-2">
            {otherMachines > 1 ? (
              <LinkSeveralEnvironmentsAction environmentId={environmentId} />
            ) : null}
            <LinkEnvironmentAction environmentId={environmentId} />
          </div>
        ) : null
      }
    >
      {links.error ? (
        <SettingsRow title={gt`Could not load linked environments`} description={links.error} />
      ) : !links.data ? (
        <SettingsRow title={gt`Loading linked environments…`} role="status" />
      ) : links.data.links.length === 0 ? (
        <SettingsRow
          title={gt`No linked environments`}
          description={gt`Link another machine running T3 Code, such as a VPS, so agents here can launch and drive threads there.`}
        />
      ) : (
        links.data.links.map((link) => (
          <LinkedEnvironmentRow
            key={link.environmentId}
            environmentId={environmentId}
            link={link}
          />
        ))
      )}
    </SettingsSection>
  );
}

function LinkedEnvironmentRow({
  environmentId,
  link,
}: {
  readonly environmentId: EnvironmentId;
  readonly link: PeerLinkSummary;
}) {
  const gt = useGT();
  const m = useMessages();
  const nowMinute = useNowMinute();
  const health = peerLinkHealth(link, DateTime.makeUnsafe(nowMinute));
  const canUnlink = useAtomValue(peerLinkEnvironment.unlink.permissionAtom(environmentId));
  const { busy, forget } = useForgetPeerLink(environmentId, link);
  const [renewing, setRenewing] = useState(false);
  const [linkingBack, setLinkingBack] = useState(false);
  // The link's session lives on the machine it links to, and renewing it needs access
  // management there, so only machines this app is signed in to offer it.
  const savedPeer = useEnvironment(link.environmentId);
  const mayManagePeer = useEnvironmentScope(link.environmentId, AuthAccessWriteScope);
  const mayManageHere = useEnvironmentScope(environmentId, AuthAccessWriteScope);
  const canSetExpiry = link.peerSessionId !== undefined && savedPeer !== null && mayManagePeer;
  const canReadPeer = savedPeer !== null && mayManagePeer;
  const peerLinks = useEnvironmentQuery(
    canReadPeer ? peerLinkEnvironment.list({ environmentId: link.environmentId, input: {} }) : null,
    m,
  );
  const direction = linkDirection({
    canRead: canReadPeer,
    peerLinks: peerLinks.data?.links ?? null,
    failed: peerLinks.error !== null,
    environmentId,
    now: DateTime.makeUnsafe(nowMinute),
  });
  const showLinkBack = direction === "one-way" && mayManageHere;
  const runBothWays = useBothWaysRunner();
  const setExpiry = async (lifetime: AuthSessionLifetime) => {
    setRenewing(true);
    // Only this link: with no link back named, that step is skipped.
    const outcomes = await renewLinksBothWays({
      a: { environmentId, linkToOther: link },
      b: { environmentId: link.environmentId },
      lifetime,
    });
    // Each side keeps the expiry its peer last named; have both ask again, so this shows.
    await refreshLinkExpiries(environmentId, link.environmentId);
    setRenewing(false);
    const failed = renewFailedSteps(outcomes);
    if (failed.length === 0) {
      const described = describeLifetime(lifetime);
      toastManager.add({
        type: "success",
        title:
          described.kind === "never"
            ? gt("{label} never expires", { label: link.label })
            : gt(
                "{days, plural, one {{label} now expires in {days} day} other {{label} now expires in {days} days}}",
                { label: link.label, days: described.days },
              ),
      });
      return;
    }
    const failures = [...outcomes.values()].flatMap((outcome) =>
      outcome.kind === "failed" ? [outcome.failure] : [],
    );
    failureToast(
      gt("Could not change the expiry"),
      failures.includes("unsupported")
        ? gt("That machine runs an older T3 Code")
        : failures.includes("unknown_session")
          ? gt("A machine does not report its link's session. Link it again to renew.")
          : gt("Check that this app is signed in there with access management."),
    );
  };
  const linkBack = async () => {
    setLinkingBack(true);
    const outcomes = await runBothWays({
      a: environmentId,
      b: link.environmentId,
      access: link.access,
      lifetime: isNeverExpiring(link.expiresAt)
        ? { mode: "never", days: "90" }
        : DEFAULT_LIFETIME_CHOICE,
      invite: false,
    });
    setLinkingBack(false);
    if (outcomes === null) {
      failureToast(gt("Could not link back"), gt("Both machines must be saved in this app."));
      return;
    }
    const step = outcomes.get("b_to_a");
    if (step?.kind === "done" || step?.kind === "kept") {
      toastManager.add({
        type: "success",
        title: gt("{label} now links back here", { label: link.label }),
      });
      peerLinks.refresh();
      return;
    }
    failureToast(
      gt("Could not link back"),
      step?.kind === "failed"
        ? (step.detail ??
            (step.failure === "unsupported"
              ? gt("That machine runs an older T3 Code")
              : gt("Check that this app is signed in there with access management.")))
        : gt("Check that this app is signed in there with access management."),
    );
  };
  const expiryLabels: Record<RenewLifetimeId, string> = {
    "30-days": gt("30 days"),
    "1-year": gt("1 year"),
    never: gt("Never"),
  };
  const status = peerLinkStatusText(health, gt, isNeverExpiring(link.expiresAt));
  return (
    <div className={ITEM_ROW_CLASSNAME}>
      <div className={ITEM_ROW_INNER_CLASSNAME}>
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex min-h-5 items-center gap-1.5">
            <ConnectionStatusDot
              tooltipText={status}
              dotClassName={
                health.kind === "reachable"
                  ? health.expiresInDays === null
                    ? "bg-success"
                    : "bg-warning"
                  : health.kind === "expired" || health.kind === "failing"
                    ? "bg-destructive"
                    : "bg-muted-foreground/30"
              }
              pingClassName={null}
            />
            <h3 className="text-sm font-medium text-foreground" dir={textDirection(link.label)}>
              {link.label}
            </h3>
          </div>
          <p className="text-xs text-muted-foreground">
            {m(accessConfig[link.access].label)} · {status}
            {direction === "two-way" ? (
              <>
                {" · "}
                <span className="font-medium text-success">{gt("Two-way")}</span>
              </>
            ) : direction === "one-way" ? (
              <>
                {" · "}
                <span className="font-medium text-warning">{gt("One-way")}</span>
              </>
            ) : direction === "unknown" ? (
              <>
                {" · "}
                <Tooltip>
                  <TooltipTrigger render={<span className="italic" />}>
                    {gt("Two-way unknown")}
                  </TooltipTrigger>
                  <TooltipPopup side="top">
                    {peerLinks.error !== null
                      ? gt("Could not read {label}''s links: {error}", {
                          label: link.label,
                          error: peerLinks.error,
                        })
                      : savedPeer === null
                        ? gt(
                            "{label} isn''t in this app''s environment list, so it can''t see that machine''s links.",
                            { label: link.label },
                          )
                        : gt(
                            "This app isn''t signed in to {label} with Manage access, so it can''t see that machine''s links.",
                            { label: link.label },
                          )}
                  </TooltipPopup>
                </Tooltip>
              </>
            ) : null}
          </p>
          <p className="truncate text-xs text-muted-foreground/80">{link.urls.join(", ")}</p>
        </div>
        {canUnlink ? (
          <div className="flex w-full shrink-0 items-center gap-2 sm:w-auto sm:justify-end">
            {showLinkBack ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={busy || renewing || linkingBack}
                      onClick={() => void linkBack()}
                    >
                      {linkingBack ? gt("Linking…") : gt("Link back")}
                    </Button>
                  }
                />
                <TooltipPopup side="top">
                  {gt(
                    "Makes {label} link to this machine too. To undo, forget this machine in {label}''s Linked environments.",
                    { label: link.label },
                  )}
                </TooltipPopup>
              </Tooltip>
            ) : null}
            {canSetExpiry && health.kind !== "expired" ? (
              <Menu>
                <MenuTrigger
                  render={
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={busy || renewing || linkingBack}
                    />
                  }
                >
                  {renewing ? gt("Updating…") : gt("Expiry")}
                </MenuTrigger>
                <MenuPopup align="end">
                  {RENEW_LIFETIMES.map(({ id, lifetime }) => (
                    <MenuItem key={id} onClick={() => void setExpiry(lifetime)}>
                      {expiryLabels[id]}
                    </MenuItem>
                  ))}
                </MenuPopup>
              </Menu>
            ) : null}
            <Button
              size="xs"
              variant="destructive-outline"
              disabled={busy}
              onClick={() => void forget()}
            >
              {busy ? gt`Forgetting…` : gt`Forget`}
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function LinkEnvironmentAction({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  return (
    <LinkEnvironmentDialog
      environmentId={environmentId}
      open={open}
      onOpenChange={setOpen}
      trigger={
        <DialogTrigger
          render={
            <Button size="xs" variant="default">
              <PlusIcon className="size-3" />
              {gt({ context: "verb, links an environment" })`Link`}
            </Button>
          }
        />
      }
    />
  );
}

/** What the link dialog opens with when something other than its own button opened it. */
export interface LinkEnvironmentPrefill {
  /** The machine to link to, by environment id, or `ANOTHER_ADDRESS` with `address`. */
  readonly choice: string | null;
  readonly address?: string;
  /** With `address`: more addresses for the same machine, used while `address` is left as is. */
  readonly alternateAddresses?: ReadonlyArray<string>;
  /** The addresses are the linking machine's own saved ones: a code got through a link uses them. */
  readonly saved?: boolean;
  /** With `address`: the machine that must answer there, while the address is left as is. */
  readonly expected?: { readonly environmentId: EnvironmentId; readonly label: string };
  /**
   * With `address`: the machine there, and one of this app's that links to it at full access and
   * so can get the pairing code from it.
   */
  readonly through?: {
    readonly viaEnvironmentId: EnvironmentId;
    readonly environmentId: EnvironmentId;
    readonly label: string;
  };
}

/**
 * The one link flow. When this client is connected to the picked machine and may create pairing
 * links there, it mints the code itself; otherwise it asks for one.
 */
export function LinkEnvironmentDialog({
  environmentId,
  open,
  onOpenChange,
  trigger = null,
  prefill,
}: {
  readonly environmentId: EnvironmentId;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly trigger?: ReactNode;
  readonly prefill?: LinkEnvironmentPrefill;
}) {
  const gt = useGT();
  const m = useMessages();
  const setOpen = onOpenChange;
  // Named in the title: from the map, nothing else on screen says which machine is linking.
  const source = useEnvironment(environmentId);
  const saved = useLinkableMachines(environmentId, open);
  const routes = useLinkThroughRoutes(environmentId, open);
  // Machines this app has no entry for are still pickable when one of its environments links
  // to them at full access.
  const machines = [
    ...saved,
    ...[...routes.values()]
      .filter((route) => saved.every((machine) => machine.environmentId !== route.environmentId))
      .map((route) => ({
        environmentId: route.environmentId,
        label: route.label,
        machine: "server" as const,
        connected: false,
        connectOnly: false,
        linked: false,
        saved: null,
        urls: route.urls,
      })),
  ];
  // Null until the user picks; with no other machines known, only an address is left.
  const [choice, setChoice] = useState<string | null>(prefill?.choice ?? null);
  const [address, setAddress] = useState(prefill?.address ?? "");
  // Kept with the target it was pasted for, so it never goes to another machine or address.
  const [pasted, setPasted] = useState({ key: "", code: "" });
  // The target the user chose to paste a code for while this app could not create one.
  const [manualFor, setManualFor] = useState<string | null>(null);
  const [access, setAccess] = useState<AuthMcpClientAccess>("approval-required");
  const [busy, setBusy] = useState(false);
  const [bothWays, setBothWays] = useState(true);
  const [lifetime, setLifetime] = useState<LifetimeChoice>(DEFAULT_LIFETIME_CHOICE);
  const [bothWaysOutcomes, setBothWaysOutcomes] = useState<ReadonlyMap<
    BothWaysStep,
    BothWaysOutcome
  > | null>(null);
  const runBothWays = useBothWaysRunner();
  const warnLifetimeIgnored = () =>
    toastManager.add({
      type: "warning",
      title: gt("That machine runs an older T3 Code"),
      description: gt(
        "It ignored the device lifetime, so the device signs in for the default 30 days.",
      ),
    });
  // Machines whose minting already failed, so the dialog asks for a code instead.
  const [mintFailed, setMintFailed] = useState<ReadonlySet<EnvironmentId>>(new Set());
  // Enter then a click can both run before a re-render; this guard is synchronous.
  const inFlight = useRef(false);
  const formId = useId();
  const link = useAtomCommand(peerLinkEnvironment.link, { label: LINK_COMMAND_LABEL });
  const linkOnTarget = useAtomCommand(peerLinkEnvironment.link, {
    label: "link environment back",
    // The failure cause holds the request, and with it the code; keep it out of the console.
    reportFailure: false,
    reportDefect: false,
  });
  const pairThrough = useAtomCommand(peerLinkEnvironment.pairLink, {
    label: "pair link through a linked environment",
    // The answer is a credential; keep it out of the console.
    reportFailure: false,
    reportDefect: false,
  });
  // Machines that would not give a code through a link, so the dialog asks for one instead.
  const [throughFailed, setThroughFailed] = useState<ReadonlySet<EnvironmentId>>(new Set());
  const [alsoLinkBack, setAlsoLinkBack] = useState(false);
  const selected = choice ?? (machines.length === 0 ? ANOTHER_ADDRESS : null);
  // Only for the machine the dialog opened for: another choice or address is another machine.
  const prefilledAddress =
    selected === ANOTHER_ADDRESS && address.trim() === (prefill?.address ?? "").trim();
  const prefilledThrough = prefilledAddress ? (prefill?.through ?? null) : null;
  const prefilledExpected = prefilledAddress ? (prefill?.expected ?? null) : null;
  const machine = machines.find((candidate) => candidate.environmentId === selected) ?? null;
  const targetId = machine?.environmentId ?? null;
  const prepared = usePreparedConnection(targetId);
  const mayMint = useEnvironmentScope(targetId, AuthAccessWriteScope);
  const mintDenied = useEnvironmentScopeDenied(targetId, AuthAccessWriteScope);
  // A picked machine that left the list has no address here either.
  const needsAddress = selected !== null && (machine === null || machine.urls.length === 0);
  const targetKey = `${selected ?? ""}\n${needsAddress ? address.trim() : ""}`;
  const pairingCode = pasted.key === targetKey ? pasted.code : "";
  const failedHere = targetId !== null && mintFailed.has(targetId);
  const pairingInput = {
    machine: machine ?? undefined,
    needsAddress,
    prepared: Option.isSome(prepared),
    access: mayMint ? "granted" : mintDenied ? "denied" : "pending",
    mintFailed: failedHere,
    pasted: pairingCode.trim().length > 0,
    pasteChosen: manualFor === targetKey,
  } satisfies LinkPairingInput;
  const pairing = linkPairing(pairingInput);
  // Dropped during render, keyed off the machine's own state rather than the form shown.
  const stale = staleLinkChoices(pairingInput);
  if (stale.mintFailed) {
    setMintFailed((failed) => new Set([...failed].filter((id) => id !== targetId)));
  }
  if (stale.pasteChosen) setManualFor(null);
  const canMint = pairing.kind === "mint";
  // Minting with this client's own session there comes first: it needs no third machine. A pasted
  // code wins over a route, even one that shows up after the paste.
  const throughCandidate = pairingInput.pasted
    ? null
    : (prefilledThrough ?? (targetId === null || canMint ? null : (routes.get(targetId) ?? null)));
  const via = useEnvironment(throughCandidate?.viaEnvironmentId ?? null);
  // The environment holding the link refuses a level this client's session there does not hold.
  const mayPairThrough = useAtomValue(
    peerLinkEnvironment.pairLink.permissionAtom(
      throughCandidate?.viaEnvironmentId ?? null,
      throughCandidate === null
        ? undefined
        : { environmentId: throughCandidate.environmentId, access },
    ),
  );
  const through =
    throughCandidate !== null &&
    via !== null &&
    mayPairThrough &&
    !throughFailed.has(throughCandidate.environmentId)
      ? throughCandidate
      : null;
  const waiting =
    through === null && (pairing.kind === "checking" || pairing.kind === "unavailable")
      ? pairing
      : null;
  const linkBack = useLinkBackOffers(environmentId, targetId === null ? [] : [targetId], open);
  const backOffer = linkBack.offerFor(targetId);
  // A bi-directional link mints a code on each machine with this app's own sessions, so only a
  // machine this app is signed in to offers it. It replaces the plain link back there.
  const canLinkBothWays = machine !== null && canMint;
  const linkingBothWays = canLinkBothWays && bothWays;
  const ready =
    (through !== null ||
      (selected !== null &&
        (!needsAddress || address.trim().length > 0) &&
        (canMint || pairingCode.trim().length > 0))) &&
    (!linkingBothWays || isLifetimeChoiceValid(lifetime));
  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) {
      setChoice(prefill?.choice ?? null);
      setAddress(prefill?.address ?? "");
      setPasted({ key: "", code: "" });
      setManualFor(null);
      setAccess("approval-required");
      setMintFailed(new Set());
      setThroughFailed(new Set());
      setAlsoLinkBack(false);
      setBothWays(true);
      setLifetime(DEFAULT_LIFETIME_CHOICE);
      setBothWaysOutcomes(null);
    }
  };
  // Settles to what to link with, or null after reporting why the linked machine gave no code.
  const resolveThrough = async (
    target: NonNullable<typeof through>,
    saved: ReadonlyArray<string> | null,
  ) => {
    const asked = await pairThrough({
      environmentId: target.viaEnvironmentId,
      input: { environmentId: target.environmentId, access },
    });
    if (asked._tag === "Success" && asked.value.type === "credential") {
      // A link the source has stays at its own addresses, not the other machine's.
      const [url, ...alternateUrls] = saved ?? asked.value.urls;
      if (url !== undefined) {
        return {
          url,
          ...(alternateUrls.length > 0 ? { alternateUrls } : {}),
          expectedEnvironmentId: asked.value.environmentId,
          expectedLabel: asked.value.label,
          pairingCode: asked.value.credential,
        };
      }
    }
    if (asked._tag === "Failure" && isAtomCommandInterrupted(asked)) return null;
    setThroughFailed((failed) => new Set(failed).add(target.environmentId));
    failureToast(
      gt`${{ via: via?.label ?? "" }} could not get a pairing code from ${{ target: target.label }}`,
      gt`Enter its address and a pairing code from it instead.`,
    );
    return null;
  };
  // Settles to the code to link with, or null after reporting why there is none.
  const resolvePairingCode = async () => {
    if (!canMint || targetId === null) return pairingCode.trim();
    const minted = await mintPairingCodeOn(targetId, access);
    if (Result.isSuccess(minted)) return minted.success;
    setMintFailed((failed) => new Set(failed).add(targetId));
    failureToast(gt`Could not link the environment`, linkRequestFailureMessage(minted.failure, m));
    return null;
  };
  const submitBothWays = async (target: NonNullable<typeof machine>) => {
    inFlight.current = true;
    setBusy(true);
    const outcomes = await runBothWays({
      a: environmentId,
      b: target.environmentId,
      access,
      lifetime,
      ...(bothWaysOutcomes === null ? {} : { previous: bothWaysOutcomes }),
    });
    inFlight.current = false;
    setBusy(false);
    if (outcomes === null) {
      failureToast(
        gt("Could not link the environment"),
        gt("Both machines must be saved in this app."),
      );
      return;
    }
    setBothWaysOutcomes(outcomes);
    const summary = summarizeBothWays(outcomes);
    // With every link kept as it was, or the invite skipped for want of an address, the results
    // stay up to say so.
    if (summary.closable) {
      toastManager.add({
        type: "success",
        title: summary.invited
          ? gt("Linked {label} bi-directionally and invited its desktop app to connect", {
              label: target.label,
            })
          : gt("Linked {label} bi-directionally", { label: target.label }),
      });
      if (summary.lifetimeIgnored) warnLifetimeIgnored();
      handleOpenChange(false);
    }
  };
  const submit = async () => {
    if (linkingBothWays && machine !== null) {
      if (!inFlight.current && ready) await submitBothWays(machine);
      return;
    }
    const [url, ...alternateUrls] =
      machine !== null && !needsAddress
        ? machine.urls
        : prefilledAddress
          ? [address.trim(), ...(prefill?.alternateAddresses ?? [])]
          : [address.trim()];
    if (inFlight.current || !ready || url === undefined) return;
    inFlight.current = true;
    setBusy(true);
    const throughInput =
      through === null
        ? null
        : await resolveThrough(
            through,
            prefilledAddress && prefill?.saved ? [url, ...alternateUrls] : null,
          );
    const code = through === null ? await resolvePairingCode() : null;
    const result =
      through !== null
        ? throughInput === null
          ? null
          : await link({ environmentId, input: { ...throughInput, access } })
        : code === null
          ? null
          : await link({
              environmentId,
              input: {
                url,
                ...(alternateUrls.length > 0 ? { alternateUrls } : {}),
                // A typed address links alone: only this app's own addresses, or the machine the
                // dialog opened for at its address, name a machine.
                ...(machine !== null && !needsAddress
                  ? { expectedEnvironmentId: machine.environmentId, expectedLabel: machine.label }
                  : prefilledExpected !== null
                    ? {
                        expectedEnvironmentId: prefilledExpected.environmentId,
                        expectedLabel: prefilledExpected.label,
                      }
                    : {}),
                pairingCode: code,
                access,
              },
            });
    // The link back is its own link, made on the other machine: it never undoes this one.
    const back =
      result?._tag === "Success" &&
      alsoLinkBack &&
      backOffer.kind === "offered" &&
      linkBack.source !== null &&
      targetId !== null &&
      // A typed address can answer as another machine: the picked one links back only if it did.
      result.value.environmentId === targetId
        ? await linkWithMintedCode({
            machine: linkBack.source,
            access,
            mint: mintPairingCodeOn,
            link: async (input) => {
              const reverse = await linkOnTarget({ environmentId: targetId, input });
              return reverse._tag === "Success"
                ? Result.succeed(reverse.value)
                : Result.fail(squashAtomCommandFailure(reverse));
            },
          })
        : null;
    inFlight.current = false;
    setBusy(false);
    if (result === null) return;
    if (result._tag === "Success") {
      const names = { source: source?.label ?? "", target: result.value.label };
      toastManager.add({
        type: "success",
        title:
          back?.kind === "linked"
            ? gt`Linked ${{ source: names.source }} and ${{ target: names.target }} both ways`
            : gt`Linked ${{ label: result.value.label }}`,
      });
      if (back?.kind === "failed") {
        failureToast(
          gt`Could not link ${{ target: names.target }} back to ${{ source: names.source }}`,
          back.detail ?? linkBatchFailureLabel(back.failure, await getMessages()),
        );
      }
      handleOpenChange(false);
    } else if (!isAtomCommandInterrupted(result)) {
      linkFailureToast(
        gt`Could not link the environment`,
        squashAtomCommandFailure(result),
        atomCommandFailureMessage(result, await getMessages()),
      );
    }
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && busy) return;
        handleOpenChange(next);
      }}
    >
      {trigger}
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            {source === null ? (
              <T>Link an environment</T>
            ) : through !== null ? (
              gt`Link ${{ source: source.label }} to ${{ target: through.label }}`
            ) : machine === null ? (
              gt`Link ${{ label: source.label }} to another machine`
            ) : (
              gt`Link ${{ source: source.label }} to ${{ target: machine.label }}`
            )}
          </DialogTitle>
          <DialogDescription>
            <T>
              Agents here can then launch, message and wait on threads there. It appears under
              Authorized clients in that environment's Sharing & access, where it can be revoked.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form
            id={formId}
            className="space-y-4"
            autoComplete="off"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            {machines.length > 0 && (through === null || through !== prefilledThrough) ? (
              <LinkMachineSelect
                machines={machines}
                value={selected}
                disabled={busy}
                onChange={(next) => {
                  // The opt-in names one machine: it does not carry over to another.
                  if (next !== selected) setAlsoLinkBack(false);
                  setChoice(next);
                  // Outcomes belong to the machine, access and lifetime they ran with.
                  setBothWaysOutcomes(null);
                }}
              />
            ) : null}
            {machine?.linked ? (
              <p className="text-xs text-muted-foreground">
                {linkingBothWays ? (
                  <T>
                    Already linked. Bi-directional link keeps existing links as they are. To change
                    how long they last, use Expiry on the link, or Renew under Authorized clients on
                    the other machine. To change the access, forget the link first or untick
                    Bi-directional link.
                  </T>
                ) : (
                  <T>Already linked. Linking again renews it with the access you pick.</T>
                )}
              </p>
            ) : null}
            {through !== null ? (
              <p className="text-xs text-muted-foreground">
                {gt`${{ via: via?.label ?? "" }} links to ${{ target: through.label }} at full access, so it gets the pairing code. No code to paste.`}
              </p>
            ) : null}
            {needsAddress && through === null ? (
              <label className="block space-y-1.5">
                <span className="block text-xs font-medium text-foreground">
                  <T>Address</T>
                </span>
                <Input
                  value={address}
                  onChange={(event) => {
                    setAddress(event.target.value);
                    // Machines found after typing began must not hide the address being typed.
                    if (choice === null) setChoice(ANOTHER_ADDRESS);
                  }}
                  placeholder="https://box.example.ts.net"
                  disabled={busy}
                  autoFocus={machines.length === 0}
                  nativeInput
                  spellCheck={false}
                />
                {machine !== null ? (
                  <span className="block text-xs text-muted-foreground">
                    <T>
                      This app has no address for <Var>{machine.label}</Var> that another machine
                      can reach. Enter its https or Tailscale address.
                    </T>
                  </span>
                ) : null}
              </label>
            ) : null}
            {needsAddress && through === null && address.trim() ? (
              <LinkAddressWarning address={address} />
            ) : null}
            {selected === null || canMint || through !== null ? null : waiting !== null &&
              machine !== null ? (
              <LinkPairingWait
                machine={machine}
                pairing={waiting}
                disabled={busy}
                onUseCode={() => setManualFor(targetKey)}
              />
            ) : (
              <label className="block space-y-1.5">
                <span className="block text-xs font-medium text-foreground">
                  <T>Pairing code</T>
                </span>
                <Input
                  data-broadcast-field
                  value={pairingCode}
                  onChange={(event) => setPasted({ key: targetKey, code: event.target.value })}
                  placeholder={
                    machine === null
                      ? gt`From Sharing & access there, or t3 pair`
                      : gt`Paste the code`
                  }
                  disabled={busy}
                  autoComplete="one-time-code"
                  nativeInput
                  spellCheck={false}
                />
                {machine !== null && pairing.kind === "manual" && pairing.denied ? (
                  <span className="block text-xs text-muted-foreground">
                    <T>
                      Your session on <Var>{machine.label}</Var> cannot create pairing codes.
                    </T>
                  </span>
                ) : null}
                {machine !== null ? (
                  <span className="block text-xs text-muted-foreground">
                    <T>
                      Create a link on <Var>{machine.label}</Var>: Settings → Sharing & access →
                      Authorized clients → Create link, then paste its code here.
                    </T>
                  </span>
                ) : null}
              </label>
            )}
            <LinkAccessPicker
              value={access}
              onChange={(next) => {
                setAccess(next);
                setBothWaysOutcomes(null);
              }}
              disabled={busy}
            />
            {canLinkBothWays ? (
              <BothWaysOption
                checked={bothWays}
                onCheckedChange={(next) => {
                  setBothWays(next);
                  setBothWaysOutcomes(null);
                }}
                lifetime={lifetime}
                onLifetimeChange={(next) => {
                  setLifetime(next);
                  setBothWaysOutcomes(null);
                }}
                disabled={busy}
              />
            ) : machine === null || source === null ? null : backOffer.kind === "offered" ? (
              <label className="flex cursor-pointer items-start gap-2.5 text-sm has-data-disabled:cursor-default">
                <Checkbox
                  checked={alsoLinkBack}
                  disabled={busy}
                  onCheckedChange={setAlsoLinkBack}
                />
                <span className="min-w-0 space-y-0.5">
                  <span className="block font-medium text-foreground">
                    {gt`Also link ${{ target: machine.label }} back to ${{ source: source.label }}`}
                  </span>
                  <span className="block text-xs text-muted-foreground">
                    {gt`Agents on ${{ target: machine.label }} can then work on ${{ source: source.label }} too.`}
                  </span>
                </span>
              </label>
            ) : backOffer.kind === "blocked" ? (
              <p className="text-xs text-muted-foreground">
                {linkBackBlockLabel(
                  backOffer.reason,
                  { source: source.label, target: machine.label },
                  m,
                )}
              </p>
            ) : null}
            {bothWaysOutcomes !== null && machine !== null ? (
              <BothWaysResults
                outcomes={bothWaysOutcomes}
                aLabel={source?.label ?? gt("This machine")}
                bLabel={machine.label}
              />
            ) : null}
          </form>
        </DialogPanel>
        <DialogFooter variant="bare">
          <DialogClose disabled={busy} render={<Button variant="outline" type="button" />}>
            <T>Cancel</T>
          </DialogClose>
          <Button form={formId} type="submit" disabled={busy || !ready}>
            {busy
              ? gt`Linking…`
              : bothWaysOutcomes !== null
                ? gt`Retry`
                : gt({ context: "verb, links an environment" })`Link`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

/** What a link's health means for the user, in a sentence. */
export function peerLinkStatusText(
  health: PeerLinkHealth,
  gt: ReturnType<typeof useGT>,
  neverExpires = false,
): string {
  return health.kind === "expired"
    ? gt`Expired. Link it again with a new pairing code.`
    : health.kind === "unreachable"
      ? (health.detail ?? gt`Not answering right now.`)
      : health.kind === "failing"
        ? health.detail
        : health.expiresInDays !== null
          ? gt`${plural(
              { days: health.expiresInDays },
              {
                one: part`Expires in ${{ days: health.expiresInDays }} day. Link it again to renew.`,
                other: part`Expires in ${{ days: health.expiresInDays }} days. Link it again to renew.`,
              },
            )}`
          : neverExpires
            ? gt`Never expires`
            : gt`Reachable`;
}

/** Forgets `link` from `environmentId` after the user confirms. */
export function useForgetPeerLink(environmentId: EnvironmentId, link: PeerLinkSummary) {
  const gt = useGT();
  const unlink = useAtomCommand(peerLinkEnvironment.unlink, { label: UNLINK_COMMAND_LABEL });
  const [busy, setBusy] = useState(false);
  const forget = async () => {
    const confirmed = await (requestConfirmDialog(
      gt`Forget ${{ label: link.label }}? Agents here stop working there, and their session on ${{ label: link.label }} ends too if it answers.`,
      { variant: "destructive" },
    ) ?? Promise.resolve(false));
    if (!confirmed) return;
    setBusy(true);
    const result = await unlink({ environmentId, input: { environmentId: link.environmentId } });
    setBusy(false);
    if (result._tag === "Success") {
      if (result.value.removed && result.value.endedThere !== true) {
        toastManager.add({
          type: "warning",
          title: gt`${{ label: link.label }} did not answer`,
          description: gt`Revoke "T3 Code · …" in ${{ label: link.label }}'s Sharing & access to end the session there too.`,
        });
      }
    } else if (!isAtomCommandInterrupted(result)) {
      failureToast(
        gt`Could not forget the link`,
        atomCommandFailureMessage(result, await getMessages()),
      );
    }
  };
  return { busy, forget };
}
