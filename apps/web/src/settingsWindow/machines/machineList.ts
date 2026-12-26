import {
  type AuthAccessSnapshot,
  type AuthClientSession,
  AuthStandardClientScopes,
  DESKTOP_APP_SESSION_SUBJECTS,
  isNeverExpiring,
  MCP_CLIENT_SESSION_SUBJECT,
  NON_RENEWABLE_SESSION_SUBJECTS,
  sessionGrantsScope,
} from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentMachineKind } from "@t3tools/contracts/environment";
import type { PeerLinkSummary } from "@t3tools/contracts/peerLink";

/** What a link's session is called on the machine it reaches, before the linking machine's name. */
const LINK_SESSION_PREFIX = "T3 Code · ";
/** A client paired through a linked machine is called `<client> · via <machine>`. */
const VIA_SEPARATOR = " · via ";

/** What this client knows of one saved machine. */
export interface MachineSource {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly kind: EnvironmentMachineKind | null;
  readonly online: boolean;
  /** The computer whose own desktop app this client is. */
  readonly thisComputer: boolean;
  /** Null when it is not connected or this client may not list access there. */
  readonly access: AuthAccessSnapshot | null;
  /** The links it holds to others; null while unknown. */
  readonly links: ReadonlyArray<PeerLinkSummary> | null;
}

/** One sign-in of a client on one machine. */
export interface ClientPlace {
  readonly environmentId: EnvironmentId;
  /** Null for a T3 Connect approval with no session right now. */
  readonly session: AuthClientSession | null;
  readonly limited: boolean;
}

/** One client: every sign-in with the same device key, or a single one that has no key. */
export interface MachineClient {
  readonly id: string;
  /** The device key, which is the same on every machine; null when it signs in without one. */
  readonly key: string | null;
  readonly name: string;
  /** The machine it was paired through, going by its label. */
  readonly via: string | null;
  readonly phone: boolean;
  readonly thisClient: boolean;
  readonly places: ReadonlyArray<ClientPlace>;
}

/**
 * `proven`: it is the computer's own desktop app, or signs with a key that app was seen with.
 * `said`: only the user's word, which changes what is shown and nothing else.
 */
export interface ComputerClient {
  readonly device: MachineClient;
  readonly by: "proven" | "said";
}

/**
 * A link's sign-in on a machine. Any machine can say that one is its own, so that never hides a
 * sign-in: it is only said beside it.
 */
export interface LinkSignIn {
  readonly environmentId: EnvironmentId;
  readonly session: AuthClientSession;
  /** The machine it says it comes from. It chose that name itself. */
  readonly saysFrom: string;
  /** The machine that says it is its own; null when none does. */
  readonly claimedBy: { readonly environmentId: EnvironmentId; readonly label: string } | null;
}

export interface ComputerRow {
  readonly type: "computer";
  readonly environmentId: EnvironmentId;
  readonly name: string;
  readonly kind: EnvironmentMachineKind | null;
  readonly online: boolean;
  readonly thisComputer: boolean;
  /** Not saved in this client; another machine links to it. */
  readonly saved: boolean;
  readonly clients: ReadonlyArray<ComputerClient>;
}

export interface ClientRow {
  readonly type: "client";
  readonly device: MachineClient;
  readonly online: boolean;
  readonly limited: boolean;
}

export type MachineRow = ComputerRow | ClientRow;

/** An agent outside T3 Code, such as ChatGPT, that signed in on a machine. */
export interface OutsideAgent {
  readonly environmentId: EnvironmentId;
  readonly session: AuthClientSession;
  readonly name: string;
}

export interface MachineList {
  readonly outsideAgents: ReadonlyArray<OutsideAgent>;
  readonly rows: ReadonlyArray<MachineRow>;
  readonly links: ReadonlyArray<LinkSignIn>;
}

const keyClientId = (key: string) => `key:${key}`;
const sessionClientId = (environmentId: EnvironmentId, sessionId: string) =>
  `session:${environmentId}:${sessionId}`;

/** Every sign-in of the client asking: each server says which session is its own. */
const THIS_CLIENT_ID = "this";

const clientId = (environmentId: EnvironmentId, session: AuthClientSession) =>
  session.proofKeyThumbprint === undefined
    ? sessionClientId(environmentId, session.sessionId)
    : keyClientId(session.proofKeyThumbprint);

/** Whether a session may do everything a normal pairing gives. */
const isFullSession = (session: AuthClientSession) =>
  AuthStandardClientScopes.every((scope) =>
    sessionGrantsScope({ ...session, authenticated: true }, scope),
  );

/** What `t3 pair` calls a sign-in nobody named, which says nothing about the device. */
const UNNAMED_PAIRING = "t3 pair";

const sessionName = (client: AuthClientSession["client"] | undefined) =>
  (client?.label === UNNAMED_PAIRING ? undefined : client?.label) ??
  ([client?.browser, client?.os].filter((part) => part !== undefined).join(" · ") || "T3 Code");

const isPhone = (client: AuthClientSession["client"] | undefined) =>
  client?.deviceType === "mobile" || client?.deviceType === "tablet";

export const isPhoneSession = (session: AuthClientSession) => isPhone(session.client);

/** The sessions other machines' links hold on `environmentId`, by session id. */
export const linkSessionOwners = (
  sources: ReadonlyArray<MachineSource>,
  environmentId: EnvironmentId,
): ReadonlyMap<string, EnvironmentId> =>
  new Map(
    sources.flatMap((source) =>
      (source.links ?? []).flatMap((link) =>
        link.environmentId === environmentId && link.peerSessionId !== undefined
          ? [[link.peerSessionId, source.environmentId] as const]
          : [],
      ),
    ),
  );

export const linkSessionName = (session: AuthClientSession): string | null => {
  const label = session.client.label;
  return session.subject === MCP_CLIENT_SESSION_SUBJECT && label?.startsWith(LINK_SESSION_PREFIX)
    ? label.slice(LINK_SESSION_PREFIX.length)
    : null;
};

interface ClientDraft {
  key: string | null;
  names: Array<{ readonly name: string; readonly at: number }>;
  phone: boolean;
  thisClient: boolean;
  desktopOf: Set<EnvironmentId>;
  places: Array<ClientPlace>;
}

/**
 * This app's keys as far as one machine is concerned: the one it signs with, from its own key
 * store, and the one that machine says it signed in with there. A machine's word never counts
 * for another, or it could pass someone else's device off as this app.
 */
export const ownKeysOn = (
  source: Pick<MachineSource, "access">,
  appKey: string | null,
): ReadonlySet<string> =>
  new Set([
    ...(appKey === null ? [] : [appKey]),
    ...(source.access?.clientSessions ?? []).flatMap((session) =>
      session.current && session.proofKeyThumbprint !== undefined
        ? [session.proofKeyThumbprint]
        : [],
    ),
  ]);

function collectClients(sources: ReadonlyArray<MachineSource>, appKey: string | null) {
  const drafts = new Map<string, ClientDraft>();
  const draftOf = (id: string, key: string | null) => {
    const known = drafts.get(id);
    if (known !== undefined) return known;
    const draft: ClientDraft = {
      key,
      names: [],
      phone: false,
      thisClient: false,
      desktopOf: new Set(),
      places: [],
    };
    drafts.set(id, draft);
    return draft;
  };
  for (const source of sources) {
    const ownKeys = ownKeysOn(source, appKey);
    const isOwn = (key: string | undefined) => key !== undefined && ownKeys.has(key);
    for (const session of source.access?.clientSessions ?? []) {
      if (session.subject === MCP_CLIENT_SESSION_SUBJECT) continue;
      const key = session.proofKeyThumbprint;
      const own = session.current || isOwn(key);
      const draft = draftOf(
        own ? THIS_CLIENT_ID : clientId(source.environmentId, session),
        own ? appKey : (key ?? null),
      );
      draft.names.push({
        name: sessionName(session.client),
        at: session.issuedAt.epochMilliseconds,
      });
      draft.phone ||= isPhone(session.client);
      draft.thisClient ||= session.current;
      if (DESKTOP_APP_SESSION_SUBJECTS.includes(session.subject)) {
        draft.desktopOf.add(source.environmentId);
      }
      draft.places.push({
        environmentId: source.environmentId,
        session,
        limited: !isFullSession(session),
      });
    }
    // An approved T3 Connect device can sign in again whenever it wants, so it has access too.
    for (const device of source.access?.connectDevices ?? []) {
      const key = device.proofKeyThumbprint;
      const draft = draftOf(
        isOwn(key) ? THIS_CLIENT_ID : keyClientId(key),
        isOwn(key) ? appKey : key,
      );
      if (draft.places.some((place) => place.environmentId === source.environmentId)) continue;
      draft.names.push({
        name: sessionName(device.client),
        at: device.approvedAt.epochMilliseconds,
      });
      draft.phone ||= isPhone(device.client);
      draft.places.push({ environmentId: source.environmentId, session: null, limited: false });
    }
  }
  return drafts;
}

/**
 * One list from what the connected machines report. A client is shown under a computer only when
 * that is proven, or when the user said so (`said`, by client id). Everything else that has
 * access keeps a row of its own: nothing with access is left out.
 */
export function buildMachineList(input: {
  readonly sources: ReadonlyArray<MachineSource>;
  readonly said: Readonly<Record<string, EnvironmentId>>;
  /** The key this app signs with, from its own key store; null until read, or when it has none. */
  readonly appKey: string | null;
}): MachineList {
  const { sources, said, appKey } = input;
  const computers = new Map<EnvironmentId, Omit<ComputerRow, "clients">>();
  for (const source of sources) {
    computers.set(source.environmentId, {
      type: "computer",
      environmentId: source.environmentId,
      name: source.label,
      kind: source.kind,
      online: source.online,
      thisComputer: source.thisComputer,
      saved: true,
    });
  }
  for (const link of sources.flatMap((source) => source.links ?? [])) {
    if (computers.has(link.environmentId)) continue;
    computers.set(link.environmentId, {
      type: "computer",
      environmentId: link.environmentId,
      name: link.label,
      kind: null,
      online: link.status === "reachable",
      thisComputer: false,
      saved: false,
    });
  }

  const thisComputer = sources.find((source) => source.thisComputer)?.environmentId;
  const underComputer = new Map<EnvironmentId, Array<ComputerClient>>();
  const rows: Array<MachineRow> = [];
  const clientRows: Array<ClientRow> = [];
  for (const [id, draft] of collectClients(sources, appKey)) {
    const newest = draft.names.reduce((latest, name) => (name.at > latest.at ? name : latest));
    const [name = newest.name, via = null] = newest.name.split(VIA_SEPARATOR);
    const device: MachineClient = {
      id,
      key: draft.key,
      name,
      via,
      phone: draft.phone,
      thisClient: draft.thisClient,
      places: draft.places,
    };
    const owners = new Set(draft.desktopOf);
    if (draft.thisClient && thisComputer !== undefined) owners.add(thisComputer);
    const [owner] = owners;
    const saidOwner = said[id];
    const place =
      owner !== undefined && owners.size === 1
        ? { environmentId: owner, by: "proven" as const }
        : saidOwner !== undefined && computers.has(saidOwner)
          ? { environmentId: saidOwner, by: "said" as const }
          : null;
    if (place !== null) {
      const list = underComputer.get(place.environmentId) ?? [];
      list.push({ device, by: place.by });
      underComputer.set(place.environmentId, list);
      continue;
    }
    clientRows.push({
      type: "client",
      device,
      online: device.places.some((where) => where.session?.connected === true),
      limited: device.places.every((where) => where.limited),
    });
  }
  for (const computer of computers.values()) {
    rows.push({ ...computer, clients: underComputer.get(computer.environmentId) ?? [] });
  }
  const byName = (left: { readonly name: string }, right: { readonly name: string }) =>
    left.name.localeCompare(right.name, undefined, { numeric: true });
  rows.sort((left, right) =>
    left.type === "computer" && right.type === "computer"
      ? Number(right.thisComputer) - Number(left.thisComputer) || byName(left, right)
      : 0,
  );
  clientRows.sort((left, right) => byName(left.device, right.device));

  const outsideAgents = sources.flatMap((source) => {
    const owners = linkSessionOwners(sources, source.environmentId);
    return (source.access?.clientSessions ?? []).flatMap((session): OutsideAgent[] =>
      session.subject === MCP_CLIENT_SESSION_SUBJECT &&
      linkSessionName(session) === null &&
      !owners.has(session.sessionId)
        ? [
            {
              environmentId: source.environmentId,
              session,
              name: sessionName(session.client),
            },
          ]
        : [],
    );
  });
  const links = sources.flatMap((source) => {
    const owners = linkSessionOwners(sources, source.environmentId);
    return (source.access?.clientSessions ?? []).flatMap((session): LinkSignIn[] => {
      const saysFrom = linkSessionName(session);
      if (saysFrom === null) return [];
      const claimer = computers.get(owners.get(session.sessionId) ?? source.environmentId);
      const claimedBy =
        owners.has(session.sessionId) && claimer !== undefined
          ? { environmentId: claimer.environmentId, label: claimer.name }
          : null;
      return [{ environmentId: source.environmentId, session, saysFrom, claimedBy }];
    });
  });
  return { rows: [...rows, ...clientRows], links, outsideAgents };
}

/** Whether a link sign-in needs a look: no machine says it is its own, or one by another name does. */
export const isStrayLink = ({ saysFrom, claimedBy }: LinkSignIn) => claimedBy?.label !== saysFrom;

const words = (text: string) =>
  text
    .toLowerCase()
    .split(/[^\p{L}\p{N}-]+/u)
    .filter((word) => word !== "");

/**
 * Which computer a client probably belongs to, going by names only: the machine it was paired
 * through, or a computer its own name mentions. A guess for the user to confirm, so it is left
 * out when two computers fit.
 */
export function suggestComputer(
  device: Pick<MachineClient, "phone" | "places">,
  computers: ReadonlyArray<Pick<ComputerRow, "environmentId" | "name">>,
): EnvironmentId | null {
  if (device.phone) return null;
  const matches = new Set<EnvironmentId>();
  for (const { session } of device.places) {
    const label = session?.client.label;
    if (label === undefined) continue;
    const [own = "", via] = label.split(VIA_SEPARATOR);
    const mentioned = new Set(words(own));
    for (const computer of computers) {
      const name = words(computer.name);
      if (via === computer.name || (name.length > 0 && name.every((word) => mentioned.has(word)))) {
        matches.add(computer.environmentId);
      }
    }
  }
  const [only] = matches;
  return matches.size === 1 && only !== undefined ? only : null;
}

/** A client's full sign-ins that end by themselves and could be kept. */
const endingSignIns = (device: MachineClient) =>
  device.places.flatMap(({ environmentId, session }) =>
    session !== null &&
    !isNeverExpiring(session.expiresAt) &&
    !NON_RENEWABLE_SESSION_SUBJECTS.includes(session.subject) &&
    isFullSession(session)
      ? [{ environmentId, session }]
      : [],
  );

/**
 * The sign-ins that confirming gives no end: those of apps proven to be on a confirmed machine,
 * and of phones the user ticked, on confirmed machines only. A client that is only said or
 * guessed to be on one chose its name itself, so it keeps its end.
 */
export function signInsToKeep(input: {
  readonly computers: ReadonlyArray<Pick<ComputerRow, "environmentId" | "clients">>;
  readonly tickedPhones: ReadonlyArray<MachineClient>;
  readonly chosen: ReadonlySet<EnvironmentId>;
}) {
  return [
    ...input.computers.flatMap((row) =>
      input.chosen.has(row.environmentId)
        ? row.clients.flatMap(({ device, by }) => (by === "proven" ? [device] : []))
        : [],
    ),
    ...input.tickedPhones,
  ]
    .flatMap(endingSignIns)
    .filter(({ environmentId }) => input.chosen.has(environmentId));
}
export type SignInToKeep = ReturnType<typeof signInsToKeep>[number];

/** Whether a client was paired through the machine called `name`, as its label says. */
export const cameThrough = (device: Pick<MachineClient, "places">, name: string) =>
  device.places.some(({ session }) => session?.client.label?.split(VIA_SEPARATOR)[1] === name);

/** How one computer's links with another stand, as the list says it. */
export type LinkState = "full" | "limited" | "ended" | "missing" | "unknown";

export function linkState(source: MachineSource, target: EnvironmentId): LinkState {
  if (source.links === null) return "unknown";
  const link = source.links.find((candidate) => candidate.environmentId === target);
  if (link === undefined) return "missing";
  if (link.status === "expired") return "ended";
  return link.access === "full-access" ? "full" : "limited";
}
