import {
  EnvironmentId,
  PluginName,
  PluginUpdated,
  type PluginUpdateResult,
  type SkillSendResult,
} from "@t3tools/contracts";
import { compareSemverVersions } from "@t3tools/shared/semver";
import * as Schema from "effect/Schema";
import { msg } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";

import { stored } from "../../machines/machinesStore";

const SentPlugin = Schema.Struct({ name: PluginName, version: Schema.NullOr(Schema.String) });

const SendMachine = Schema.Struct({
  environmentId: EnvironmentId,
  label: Schema.String,
  /** What it still has to update, or had to. */
  plugins: Schema.Array(PluginName),
  /** `waiting` is tried again by itself, `failed` only when the user asks. */
  state: Schema.Literals(["waiting", "done", "failed"]),
  updated: Schema.Array(PluginUpdated),
  detail: Schema.NullOr(Schema.String),
});
export type SendMachine = typeof SendMachine.Type;

/**
 * One send of a repository, from the click until every machine has it. Kept on this device only,
 * which finishes it: no machine is ever told by another one to run something.
 */
export const OpenSend = Schema.Struct({
  marketplace: Schema.String,
  source: EnvironmentId,
  folder: Schema.String,
  host: Schema.String,
  /** `sending` until the source machine said how the push ended. */
  phase: Schema.Literals(["sending", "refused", "pushed"]),
  /** Why it was not sent, or why that is not known yet. */
  error: Schema.NullOr(Schema.String),
  /** The ticked files, by which an answer that got lost is found out again. */
  files: Schema.Array(Schema.Struct({ path: Schema.String, id: Schema.String })),
  plugins: Schema.Array(SentPlugin),
  machines: Schema.Array(SendMachine),
});
export type OpenSend = typeof OpenSend.Type;

export const openSendsStore = stored(
  "skill-sends",
  [] as ReadonlyArray<OpenSend>,
  Schema.Array(OpenSend),
);

export const findSend = (sends: ReadonlyArray<OpenSend>, marketplace: string) =>
  sends.find((send) => send.marketplace === marketplace);

/** Machines that get the update by themselves later. */
export const waitingMachines = (send: OpenSend) =>
  send.phase === "pushed" ? send.machines.filter(({ state }) => state === "waiting") : [];

export const isOpen = (send: OpenSend) =>
  send.phase === "sending" || waitingMachines(send).length > 0;

const withEarlier = (
  now: OpenSend["plugins"],
  earlier: OpenSend["plugins"],
): OpenSend["plugins"] => [
  ...now,
  ...earlier.filter(({ name }) => !now.some((plugin) => plugin.name === name)),
];

/**
 * A repository has one open send. What an earlier one still had to do on a machine goes into the
 * new one, since updating always brings the newest version.
 */
export function startedSend(
  sends: ReadonlyArray<OpenSend>,
  next: Omit<OpenSend, "phase" | "error" | "machines">,
  machines: ReadonlyArray<Pick<SendMachine, "environmentId" | "label">>,
): ReadonlyArray<OpenSend> {
  const before = findSend(sends, next.marketplace);
  const unfinished = before?.machines ?? [];
  const known = new Set(machines.map(({ environmentId }) => environmentId));
  return [
    ...sends.filter((send) => send !== before),
    {
      ...next,
      phase: "sending",
      error: null,
      plugins: withEarlier(next.plugins, before?.plugins ?? []),
      machines: machines
        .map(({ environmentId, label }): SendMachine => {
          const earlier = unfinished.find((machine) => machine.environmentId === environmentId);
          return {
            environmentId,
            label,
            plugins: earlier === undefined || earlier.state === "done" ? [] : earlier.plugins,
            state: "waiting",
            updated: [],
            detail: null,
          };
        })
        // One that is not reached now, such as while the list is read, still waits for its update.
        .concat(
          unfinished.filter(
            (machine) => machine.state === "waiting" && !known.has(machine.environmentId),
          ),
        ),
    },
  ];
}

/** `result` says what every machine has to update; the send may list more, from an earlier one. */
export function pushedSend(
  send: OpenSend,
  result: Pick<SkillSendResult, "host" | "plugins">,
): OpenSend {
  const names = result.plugins.map(({ name }) => name);
  const machines = send.machines.map((machine) => ({
    ...machine,
    plugins: [...new Set([...machine.plugins, ...names])],
  }));
  const needed = new Set(machines.flatMap(({ plugins }) => plugins));
  return {
    ...send,
    phase: "pushed",
    error: null,
    host: result.host,
    plugins: withEarlier(result.plugins, send.plugins).filter(
      ({ name }) => names.includes(name) || needed.has(name),
    ),
    // A file outside every plugin is pushed, and no machine has anything to fetch.
    machines: machines.filter(({ plugins }) => plugins.length > 0),
  };
}

/** The version sent, when this machine has an older one after its update. */
export function olderThanSent(send: OpenSend, updated: PluginUpdated): string | null {
  const sent = send.plugins.find(({ name }) => name === updated.name)?.version ?? null;
  if (sent === null || updated.version === null || updated.claude === "missing") return null;
  const isSemver = [updated.version, sent].every((version) => /^\d+\.\d+\.\d+/.test(version));
  const order = isSemver
    ? compareSemverVersions(updated.version, sent)
    : updated.version.localeCompare(sent, "en", { numeric: true });
  return order < 0 ? sent : null;
}

export function answeredSend(
  send: OpenSend,
  environmentId: EnvironmentId,
  answer: PluginUpdateResult,
): OpenSend {
  const { plugins, detail } = answer;
  const isFailed = plugins.some(
    (plugin) =>
      plugin.claude === "failed" ||
      plugin.codex === "failed" ||
      olderThanSent(send, plugin) !== null,
  );
  const state = isFailed
    ? "failed"
    : plugins.some(({ codex }) => codex === "busy")
      ? "waiting"
      : "done";
  return changedMachine(send, environmentId, { state, updated: plugins, detail });
}

/**
 * What stays of a send whose screen is left. A refused one gives back what machines still had to get
 * from an earlier send. Null when nothing is open.
 */
export function leftSend(send: OpenSend): OpenSend | null {
  if (send.phase !== "refused") return isOpen(send) ? send : null;
  const machines = send.machines.filter(({ plugins }) => plugins.length > 0);
  return machines.length === 0 ? null : { ...send, phase: "pushed", error: null, machines };
}

export const changedMachine = (
  send: OpenSend,
  environmentId: EnvironmentId,
  change: Partial<Pick<SendMachine, "state" | "updated" | "detail">>,
): OpenSend => ({
  ...send,
  machines: send.machines.map((machine) =>
    machine.environmentId === environmentId ? { ...machine, ...change } : machine,
  ),
});

/** Without machines that are not the user's any more. Null when nothing is left of it. */
export function withoutMachines(
  send: OpenSend,
  isGone: (environmentId: EnvironmentId) => boolean,
): OpenSend | null {
  if (isGone(send.source) && send.phase === "sending") return null;
  if (!send.machines.some(({ environmentId }) => isGone(environmentId))) return send;
  const machines = send.machines.filter(({ environmentId }) => !isGone(environmentId));
  return machines.length === 0 ? null : { ...send, machines };
}

/** The default description: what the ticked files belong to. */
export function suggestedMessage(
  files: ReadonlyArray<{ readonly plugin?: string; readonly inPlugin?: string }>,
  resolve: MessageResolver,
): string {
  const skills = new Set<string>();
  const plugins = new Set<string>();
  for (const { plugin, inPlugin } of files) {
    if (plugin === undefined) continue;
    plugins.add(plugin);
    const skill = /^skills\/([^/]+)\//.exec(inPlugin ?? "")?.[1];
    if (skill !== undefined) skills.add(skill);
  }
  const [first, second, ...others] = skills;
  if (first !== undefined && second === undefined) {
    return resolve(msg`Update the ${{ first }} skill`);
  }
  if (first !== undefined && second !== undefined && others.length === 0) {
    return resolve(msg`Update the ${{ first }} and ${{ second }} skills`);
  }
  if (plugins.size === 0) return resolve(msg`Update the repo`);
  return resolve(msg`Update ${{ plugins: [...plugins].join(", ") }}`);
}

/** `orchestra / delegate / SKILL.md`: a plugin's skills folder says nothing. */
export const shownPath = (file: {
  readonly path: string;
  readonly plugin?: string;
  readonly inPlugin?: string;
}) =>
  file.plugin === undefined
    ? file.path.split("/").join(" / ")
    : [file.plugin, ...(file.inPlugin ?? "").replace(/^skills\//, "").split("/")]
        .filter(Boolean)
        .join(" / ");
