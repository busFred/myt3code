import { type AuthClientSession, AuthStandardClientScopes } from "@t3tools/contracts/auth";
import { AuthSessionId, EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PeerLinkSummary } from "@t3tools/contracts/peerLink";
import * as DateTime from "effect/DateTime";

import type { MachineSource } from "./machineList";

export const at = DateTime.makeUnsafe("2026-12-24T12:00:00.000Z");
export const env = (name: string) => EnvironmentId.make(name);

export const session = (
  id: string,
  over: Partial<Omit<AuthClientSession, "sessionId">> = {},
): AuthClientSession => ({
  sessionId: AuthSessionId.make(id),
  subject: "one-time-token",
  scopes: AuthStandardClientScopes,
  method: "dpop-access-token",
  client: { label: id, deviceType: "desktop" },
  issuedAt: at,
  expiresAt: at,
  lastConnectedAt: null,
  connected: false,
  current: false,
  ...over,
});

export const linkSession = (id: string, from: string) =>
  session(id, {
    subject: "mcp-client",
    client: { label: `T3 Code · ${from}`, deviceType: "bot" },
  });

export const link = (to: string, over: Partial<PeerLinkSummary> = {}): PeerLinkSummary => ({
  environmentId: env(to),
  label: to,
  urls: [`https://${to}.example.ts.net`],
  access: "full-access",
  linkedAt: at,
  expiresAt: at,
  lastReachedAt: null,
  lastError: null,
  status: "reachable",
  ...over,
});

export const source = (
  name: string,
  clientSessions: ReadonlyArray<AuthClientSession>,
  over: Partial<MachineSource> = {},
): MachineSource => ({
  environmentId: env(name),
  label: name,
  kind: null,
  online: true,
  thisComputer: false,
  access: { pairingLinks: [], clientSessions },
  links: [],
  ...over,
});
