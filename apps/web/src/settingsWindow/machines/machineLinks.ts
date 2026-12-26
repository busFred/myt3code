import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { isNeverExpiring } from "@t3tools/contracts/auth";
import type { PeerLink, PeerLinkSummary } from "@t3tools/contracts/peerLink";
import * as DateTime from "effect/DateTime";

/** What this client knows of a machine it could link. */
export interface LinkMachine {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly online: boolean;
  /** This client's own sign-in there may do everything, access included. */
  readonly full: boolean;
  /** It said that sign-in may not. Until it has answered, neither this nor `full` is set. */
  readonly limited: boolean;
  /** It can hold links and mint codes for them; managed policy or an old version may forbid it. */
  readonly canLink: boolean;
  /** Addresses other machines reach it at that carry a code safely. */
  readonly urls: ReadonlyArray<string>;
  /** Every address, plain http on the local network included, for a device in the user's hand. */
  readonly allUrls: ReadonlyArray<string>;
  readonly links: ReadonlyArray<PeerLinkSummary> | null;
}

/** A link from one machine to another: agents on `from` may work on `to`. */
export interface LinkPair {
  readonly from: EnvironmentId;
  readonly to: EnvironmentId;
}

/** Why a pair is left as it is. `offline` is the only one that time alone may fix. */
export type LinkPairBlock = "offline" | "limited" | "not_full" | "cannot_link" | "no_address";

export type LinkPairPlan = LinkPair &
  (
    | { readonly action: "link" }
    /** The link works, but would end by itself. */
    | { readonly action: "keep"; readonly link: PeerLinkSummary }
    | { readonly action: "none"; readonly blocked: LinkPairBlock }
  );

/** The pairs with both ends among `mine`; the same list when that is all of them. */
export function openLinksOf(
  pairs: ReadonlyArray<LinkPair>,
  mine: ReadonlyArray<EnvironmentId>,
): ReadonlyArray<LinkPair> {
  const kept = pairs.filter(({ from, to }) => mine.includes(from) && mine.includes(to));
  return kept.length === pairs.length ? pairs : kept;
}

/**
 * What "These are my machines" starts with, worked out once, before the user can confirm. Only
 * the user's own word ticks one: a link shows that someone set it up, not whose machine it is.
 */
export function firstTicks(input: {
  readonly local: EnvironmentId | null;
  /** Just added on purpose. */
  readonly added: EnvironmentId | undefined;
  readonly mine: ReadonlyArray<EnvironmentId> | null;
  /** What the app's own machine has as the user's machines, confirmed on another device. */
  readonly localList: ReadonlyArray<EnvironmentId>;
  /** Removed on any of the user's devices. Only a tick of their own takes one back. */
  readonly isRemoved: (environmentId: EnvironmentId) => boolean;
}): ReadonlySet<EnvironmentId> {
  const { local, added, mine, localList } = input;
  return new Set([
    ...(local === null ? [] : [local]),
    ...(added === undefined ? [] : [added]),
    ...[...(mine ?? []), ...localList].filter((id) => !input.isRemoved(id)),
  ]);
}

/** The user's own word first, then the first ticks: a machine that shows up later has none. */
export const isTicked = (
  first: ReadonlySet<EnvironmentId> | null,
  picked: ReadonlyMap<string, boolean>,
  environmentId: EnvironmentId,
): boolean => picked.get(environmentId) ?? first?.has(environmentId) === true;

export const linkPairKey = ({ from, to }: LinkPair) => `${from}>${to}`;

function planPair(from: LinkMachine, to: LinkMachine): LinkPairPlan | null {
  const pair = { from: from.environmentId, to: to.environmentId };
  const blocked = (reason: LinkPairBlock): LinkPairPlan => ({
    ...pair,
    action: "none",
    blocked: reason,
  });
  if (!from.online || !to.online || from.links === null) return blocked("offline");
  const link = from.links.find((candidate) => candidate.environmentId === to.environmentId);
  const works = link !== undefined && link.status !== "expired";
  // A lower access was chosen on purpose, so nothing here ever raises it.
  if (link !== undefined && link.access !== "full-access") return blocked("limited");
  if (works && isNeverExpiring(link.expiresAt)) return null;
  if (!from.full || !to.full) return blocked("not_full");
  if (works) return { ...pair, action: "keep", link };
  if (!from.canLink || !to.canLink) return blocked("cannot_link");
  if (to.urls.length === 0) return blocked("no_address");
  return { ...pair, action: "link" };
}

/**
 * What is missing for `chosen` machines to have each other, both ways and without an end. Pairs
 * that already do are left out. A machine being removed is never linked again.
 */
export function planLinks(input: {
  readonly machines: ReadonlyArray<LinkMachine>;
  readonly chosen: ReadonlySet<EnvironmentId>;
  readonly removing: ReadonlySet<EnvironmentId>;
  /** Only pairs with this machine, as when it was just added. */
  readonly around?: EnvironmentId;
}): ReadonlyArray<LinkPairPlan> {
  const machines = input.machines.filter(
    (machine) =>
      input.chosen.has(machine.environmentId) && !input.removing.has(machine.environmentId),
  );
  return machines.flatMap((from) =>
    machines.flatMap((to) => {
      if (from === to) return [];
      if (
        input.around !== undefined &&
        from.environmentId !== input.around &&
        to.environmentId !== input.around
      ) {
        return [];
      }
      const plan = planPair(from, to);
      return plan === null ? [] : [plan];
    }),
  );
}

export type LinkPairOutcome =
  | { readonly kind: "done" }
  | { readonly kind: "blocked"; readonly reason: LinkPairBlock }
  | { readonly kind: "failed"; readonly detail: string | null };

/** What the linking machine kept, which may be an older link that was there before. */
export function linkedOutcome(
  link: Pick<PeerLink, "access" | "expiresAt">,
  nowMillis: number,
): LinkPairOutcome {
  if (link.access !== "full-access") return { kind: "blocked", reason: "limited" };
  return DateTime.toEpochMillis(link.expiresAt) > nowMillis
    ? { kind: "done" }
    : { kind: "failed", detail: null };
}

/** Makes the links one after the other, so progress reads in order and no machine is flooded. */
export async function runLinkPlan(input: {
  readonly plan: ReadonlyArray<LinkPairPlan>;
  readonly link: (pair: LinkPair) => Promise<LinkPairOutcome>;
  readonly keep: (pair: LinkPair, link: PeerLinkSummary) => Promise<LinkPairOutcome>;
  /** Asked before each one: a removal can start while this runs. */
  readonly isRemoving: (environmentId: EnvironmentId) => boolean;
  readonly onOutcome: (pair: LinkPair, outcome: LinkPairOutcome) => void;
}): Promise<void> {
  for (const step of input.plan) {
    const pair = { from: step.from, to: step.to };
    if (input.isRemoving(step.from) || input.isRemoving(step.to)) continue;
    if (step.action === "none") {
      input.onOutcome(pair, { kind: "blocked", reason: step.blocked });
      continue;
    }
    const outcome = await (
      step.action === "link" ? input.link(pair) : input.keep(pair, step.link)
    ).catch((): LinkPairOutcome => ({ kind: "failed", detail: null }));
    input.onOutcome(pair, outcome);
  }
}
