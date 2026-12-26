import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  PluginName,
  PluginUpdated,
  type PluginUpdateResult,
  type SkillSendCheck,
  type SkillSendFile,
  type SkillSendResult,
} from "@t3tools/contracts/agentFiles";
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
  /** Tells an answer to an earlier send of the repository apart. Older versions stored none. */
  id: Schema.optionalKey(Schema.String),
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
  /** Those an earlier send pushed that machines still wait for, with the versions it pushed. */
  owed: Schema.optionalKey(Schema.Array(SentPlugin)),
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

/** Machines that get an update by themselves later; of a refused send, one an earlier send owes. */
export const waitingMachines = (send: OpenSend) =>
  send.phase === "sending"
    ? []
    : send.machines.filter(({ state, plugins }) => state === "waiting" && plugins.length > 0);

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
 * Not known to have arrived. It may have, so every machine is asked for its plugins, without a
 * version to hold them to. That does no harm: updating only brings what was pushed.
 */
export function unclearSend(send: OpenSend, error: string): OpenSend {
  const names = send.plugins.map(({ name }) => name);
  return {
    ...send,
    phase: "refused",
    error,
    plugins: withEarlier(
      send.owed ?? [],
      names.map((name) => ({ name, version: null })),
    ),
    machines: send.machines.map((machine) => ({
      ...machine,
      plugins: [...new Set([...machine.plugins, ...names])],
    })),
  };
}

/**
 * A repository has one open send. What an earlier one still had to do on a machine goes into the
 * new one, since updating always brings the newest version.
 */
export function startedSend(
  sends: ReadonlyArray<OpenSend>,
  next: Omit<OpenSend, "phase" | "error" | "machines" | "owed">,
  machines: ReadonlyArray<Pick<SendMachine, "environmentId" | "label">>,
): ReadonlyArray<OpenSend> {
  const last = findSend(sends, next.marketplace);
  const before = last?.phase === "sending" ? unclearSend(last, "") : last;
  const unfinished = (before?.machines ?? []).map((machine) => ({
    ...machine,
    plugins: machine.state === "done" ? [] : machine.plugins,
  }));
  const owed = before?.plugins ?? [];
  const known = new Set(machines.map(({ environmentId }) => environmentId));
  return [
    ...sends.filter((send) => send !== last),
    {
      ...next,
      phase: "sending",
      error: null,
      plugins: withEarlier(next.plugins, owed),
      owed,
      machines: machines
        .map(({ environmentId, label }): SendMachine => {
          const earlier = unfinished.find((machine) => machine.environmentId === environmentId);
          return {
            environmentId,
            label,
            plugins: earlier?.plugins ?? [],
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
  // Whatever a machine answered before, it has not updated since this push.
  const machines = send.machines.map((machine) => ({
    ...machine,
    plugins: [...new Set([...machine.plugins, ...names])],
    state: "waiting" as const,
    updated: [],
    detail: null,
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

/** Nothing of it was pushed, so only what an earlier send pushed is still to be had. */
export const refusedSend = (send: OpenSend, error: string): OpenSend => ({
  ...send,
  phase: "refused",
  error,
  plugins: send.owed ?? send.plugins,
});

/**
 * Whether a push whose answer never came did not happen, by what the repository still has. A ticked
 * file counts by its path: it can have changed again since.
 */
export const isStillUnsent = (
  send: OpenSend,
  check: Pick<SkillSendCheck, "commits"> & { readonly files: ReadonlyArray<{ path: string }> },
) =>
  check.commits > 0 ||
  send.files.some(({ path }) => check.files.some((file) => file.path === path));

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

/**
 * What a machine answered when it was asked for `asked`. A send that began since is still to be
 * asked for. A text instead of an answer says why there is none.
 */
export function answeredSend(
  send: OpenSend,
  asked: Pick<OpenSend, "id">,
  environmentId: EnvironmentId,
  answer: PluginUpdateResult | string,
): OpenSend {
  if (send.id !== asked.id) return send;
  if (typeof answer === "string") {
    return changedMachine(send, environmentId, { state: "failed", updated: [], detail: answer });
  }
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
  const machines = send.machines.filter(
    ({ state, plugins }) => state !== "done" && plugins.length > 0,
  );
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

type PlacedFile = Pick<SkillSendFile, "path" | "plugin" | "inPlugin">;

/** `orchestra / delegate / SKILL.md`: a plugin's skills folder says nothing. */
const shortPath = ({ path, plugin, inPlugin = "" }: PlacedFile) =>
  plugin === undefined
    ? path.split("/").join(" / ")
    : [plugin, ...inPlugin.replace(/^skills\//, "").split("/")].filter(Boolean).join(" / ");

/** How to show each file of a list, by its path. Those that would look the same show all of it. */
export function shownPaths(files: ReadonlyArray<PlacedFile>): ReadonlyMap<string, string> {
  const counts = new Map<string, number>();
  for (const file of files) {
    const short = shortPath(file);
    counts.set(short, (counts.get(short) ?? 0) + 1);
  }
  return new Map(
    files.map((file) => {
      const short = shortPath(file);
      return [file.path, counts.get(short) === 1 ? short : file.path];
    }),
  );
}

/** What there is to know about a file before it is sent, also when it goes along by itself. */
export function fileNote(
  file: SkillSendFile,
  versionOf: string | undefined,
  resolve: MessageResolver,
): string {
  const { change, newCommits, editedHere, isPartlyStaged } = file;
  return [
    ...(change === "deleted" ? [resolve(msg`deleted`)] : []),
    ...(newCommits === undefined
      ? []
      : [
          newCommits.count === 1
            ? resolve(msg`1 new commit`)
            : resolve(msg`${{ count: newCommits.count }} new commits`),
        ]),
    editedHere ? resolve(msg`edited here`) : resolve(msg`changed outside T3 Code`),
    ...(isPartlyStaged ? [resolve(msg`partly staged in Git, so it can't be sent`)] : []),
    ...(versionOf === undefined
      ? []
      : [resolve(msg`goes along: it holds the version of ${{ name: versionOf }}`)]),
  ].join(", ");
}
