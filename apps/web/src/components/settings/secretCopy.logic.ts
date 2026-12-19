import {
  type EnvironmentId,
  isSecretReference,
  type McpServerConfig,
  type ServerConfig,
  SettingsSecretCopySlot,
  type SettingsSecretCopyRefusal,
  type SettingsSecretCopyResult,
} from "@t3tools/contracts";
import { offersLinkedEnvironments } from "@t3tools/client-runtime/link-request";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { msg } from "gt-react";

import { mSource as m } from "gt-react";
import type { MessageResolver } from "../../i18n/messages";

/** One saved key to send, named the way the user sees it. Never holds the value. */
export interface SecretCopyItem {
  readonly slot: SettingsSecretCopySlot;
  readonly label: string;
}

export interface SecretCopyTarget {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}

export interface SecretCopyOutcome {
  readonly target: SecretCopyTarget;
  readonly item: SecretCopyItem;
  readonly result: SettingsSecretCopyResult;
}

const decodeSlot = Schema.decodeUnknownOption(SettingsSecretCopySlot);

/** `undefined` when the parts do not name a slot the server accepts. */
export const secretCopySlot = (slot: unknown): SettingsSecretCopySlot | undefined =>
  Option.getOrUndefined(decodeSlot(slot));

/**
 * Whether this environment can send saved keys to the ones it links to: it has the route, and
 * linked environments are on. The caller's scopes are checked separately.
 */
export const canSendSecrets = (config: Pick<ServerConfig, "environment" | "settings"> | null) =>
  config?.environment.capabilities.peerSettingsSecretCopy === true &&
  offersLinkedEnvironments(config);

/** A saved text generator key, as clients see it: a non-empty value that is not a reference. */
export const textGeneratorKeyStored = (apiKey: unknown): boolean =>
  typeof apiKey === "string" && apiKey !== "" && !isSecretReference(apiKey);

/** The saved sensitive headers or variables of an MCP server, as slots of server `name`. */
export function mcpServerSecretSlots(
  name: string,
  config: McpServerConfig | undefined,
): ReadonlyArray<SecretCopyItem> {
  if (config === undefined) return [];
  const http = config.transport.type === "http";
  const variables =
    config.transport.type === "http" ? config.transport.headers : config.transport.env;
  return variables.flatMap((variable) => {
    if (!variable.sensitive || variable.valueRedacted !== true) return [];
    const slot = secretCopySlot({
      kind: "mcpServer",
      server: name,
      variable: http ? "header" : "env",
      name: variable.name,
    });
    return slot === undefined ? [] : [{ slot, label: variable.name }];
  });
}

const REFUSAL_REASONS: Record<SettingsSecretCopyRefusal, string> = {
  no_link: msg("this machine is not linked to it"),
  link_not_full_access: msg("the link is not full access, so upgrade the link"),
  linked_environments_off: msg("linked environments is turned off"),
  relay_address_refused: msg("only direct addresses are allowed, not T3 Connect"),
  source_not_stored: msg("no key is saved on this machine"),
  target_missing_slot: msg("it does not have this set up yet"),
  destination_mismatch: msg("it uses a different address for this server"),
  policy_locked: msg("it is managed by your organization"),
  unsupported: msg("its T3 Code is too old to receive a key"),
  unreachable: msg("it could not be reached"),
  failed: msg("the copy failed"),
};

const secretCopyRefusalReason = (
  reason: SettingsSecretCopyRefusal | undefined,
  resolve: MessageResolver = m,
): string => resolve(REFUSAL_REASONS[reason ?? "failed"]);

export interface SecretCopyReport {
  /** What did not go through, one line per machine and reason. */
  readonly lines: ReadonlyArray<string>;
  /** Machines that hold their own key; the user may send it again over theirs. */
  readonly replaceable: ReadonlyArray<SecretCopyOutcome>;
  /** The machines at least one key reached. */
  readonly copiedTo: ReadonlyArray<string>;
}

/** Groups outcomes by machine, so ten refused keys on one machine read as one line. */
export function reportSecretCopy(
  outcomes: ReadonlyArray<SecretCopyOutcome>,
  resolve: MessageResolver = m,
): SecretCopyReport {
  const lines: string[] = [];
  const copiedTo = new Set<string>();
  const byTarget = new Map<EnvironmentId, SecretCopyOutcome[]>();
  for (const outcome of outcomes) {
    byTarget.set(outcome.target.environmentId, [
      ...(byTarget.get(outcome.target.environmentId) ?? []),
      outcome,
    ]);
  }
  for (const group of byTarget.values()) {
    const label = group[0]!.target.label;
    const names = (outcome: SecretCopyOutcome[]) =>
      outcome.map(({ item }) => item.label).join(", ");
    if (group.some(({ result }) => result.outcome === "copied")) copiedTo.add(label);
    const existing = group.filter(({ result }) => result.outcome === "exists");
    if (existing.length > 0) {
      lines.push(
        resolve(
          msg`${{ machine: label }} already has its own key for ${{ names: names(existing) }}.`,
        ),
      );
    }
    const refused = new Map<SettingsSecretCopyRefusal, SecretCopyOutcome[]>();
    for (const outcome of group) {
      if (outcome.result.outcome !== "refused") continue;
      const reason = outcome.result.reason ?? "failed";
      refused.set(reason, [...(refused.get(reason) ?? []), outcome]);
    }
    for (const [reason, refusals] of refused) {
      lines.push(
        resolve(
          msg`Could not copy ${{ names: names(refusals) }} to ${{ machine: label }}: ${{ reason: secretCopyRefusalReason(reason, resolve) }}.`,
        ),
      );
    }
  }
  return {
    lines,
    replaceable: outcomes.filter(({ result }) => result.outcome === "exists"),
    copiedTo: [...copiedTo],
  };
}
