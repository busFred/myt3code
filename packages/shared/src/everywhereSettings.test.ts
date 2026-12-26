import {
  DEFAULT_SERVER_SETTINGS,
  type ServerSettings,
  type ServerSettingsPatch,
} from "@t3tools/contracts/settings";
import type { EverywhereSettings } from "@t3tools/contracts/everywhereSettings";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import {
  changedServerSettings,
  EVERYWHERE,
  everywhereProjectKey,
  keepFileEdits,
  mergeEverywhere,
  readServerSetting,
  setEverywhereEntry,
  settleEverywhere,
  withServerSettings,
} from "./everywhereSettings.ts";
import { resolveProjectSettings } from "./projectSettings.ts";
import { applyServerSettingsPatch } from "./serverSettings.ts";

const START = Date.parse("2026-12-24T12:00:00.000Z");
const PROJECT = "github.com/busfred/myt3code";

/** A server as it handles writes: an ordinary patch, entries, or both. */
function machine(id: string, saved: ServerSettingsPatch = {}, projectId?: string) {
  const projects = new Map(projectId ? [[ProjectId.make(projectId), PROJECT]] : []);
  let settings = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, saved);
  return {
    projects,
    get settings() {
      return settings;
    },
    patch(patch: ServerSettingsPatch, now = START) {
      settings = settleEverywhere(
        settings,
        applyServerSettingsPatch(settings, patch),
        patch.everywhere,
        { machineId: id, projects, now },
      );
    },
    replace(next: ServerSettings) {
      settings = next;
    },
  };
}

const everywhere = (
  setting: string,
  value: string | number | boolean | null,
  now: number,
  entries: EverywhereSettings = {},
  base?: string | number | boolean | null,
) => setEverywhereEntry(entries, setting, EVERYWHERE, value, { now, base });

describe("settleEverywhere", () => {
  it("follows on machines that had the common value and keeps the others' own", () => {
    const first = everywhere("laterMessageHoldMinutes", 20, START, {}, 5);
    const second = everywhere("laterMessageHoldMinutes", 30, START + 1000, first);
    const common = machine("common");
    const own = machine("own", { laterMessageHoldMinutes: 10 });
    const off = machine("off");
    const offOwn = machine("offOwn", { laterMessageHoldMinutes: 10 });
    for (const target of [common, own]) {
      target.patch({ everywhere: first });
      target.patch({ everywhere: second });
    }
    // These two were off for the first change.
    for (const target of [off, offOwn]) target.patch({ everywhere: second });

    expect(
      [common, own, off, offOwn].map(({ settings }) => settings.laterMessageHoldMinutes),
    ).toEqual([30, 10, 30, 10]);
    expect(own.settings.everywhere["laterMessageHoldMinutes@machine:own"]?.value).toBe(10);
  });

  it("remembers that nothing was set before, through later changes", () => {
    const first = everywhere("branchNamePrefix", "a", START, {}, null);
    const second = everywhere("branchNamePrefix", "b", START + 1000, first, "a");
    expect(second.branchNamePrefix?.base).toBeNull();
  });

  it("gives a new installation everything, except what was already changed on it", () => {
    const entries = {
      ...everywhere("laterMessageHoldMinutes", 30, START, {}, 10),
      ...everywhere("defaultRuntimeMode", "auto", START, {}, "approval-required"),
    };
    const fresh = machine("fresh", { laterMessageHoldMinutes: 7 });
    fresh.replace({ ...fresh.settings, joinedEverywhereNew: true });
    fresh.patch({ everywhere: entries });
    expect(fresh.settings.laterMessageHoldMinutes).toBe(7);
    expect(fresh.settings.defaultRuntimeMode).toBe("auto");
  });

  it("passes an app's setting on without claiming a value of its own for it", () => {
    const entries = everywhere("client.wordWrap", true, START, {}, false);
    const target = machine("one");
    target.patch({ everywhere: entries });
    expect(target.settings.everywhere).toEqual(entries);
  });

  it("settles on the newest value whatever order machines hear it in", () => {
    const older = everywhere("ghqCloneLayout", true, START);
    const newer = everywhere("ghqCloneLayout", false, START + 1);
    const tied = everywhere("ghqCloneLayout", true, START + 1);
    const orders = [
      [older, newer, tied],
      [tied, newer, older],
      [newer, tied, older],
    ];
    const results = orders.map((order) =>
      order.reduce((entries, next) => mergeEverywhere(entries, next, START), {}),
    );
    expect(results[1]).toEqual(results[0]);
    expect(results[2]).toEqual(results[0]);
    // A clock over a day ahead must not win forever.
    const future = everywhere("ghqCloneLayout", true, START + 25 * 60 * 60 * 1000);
    expect(mergeEverywhere(older, future, START)).toBe(older);
    // A clock that is behind still replaces what it knows.
    const late = everywhere("ghqCloneLayout", true, START - 60_000, newer);
    expect(mergeEverywhere(newer, late, START).ghqCloneLayout?.value).toBe(true);
  });

  it("turns a change made only on one machine, as by the phone app, into its difference", () => {
    const target = machine("one");
    target.patch({ everywhere: everywhere("ghqCloneLayout", true, START) });
    // Its default differs and nobody said what was common, so it kept its own value.
    expect(target.settings.ghqCloneLayout).toBe(false);
    target.patch({ ghqCloneLayout: true }, START + 1000);
    expect(target.settings.everywhere["ghqCloneLayout@machine:one"]).not.toHaveProperty("value");
    target.patch({ everywhere: everywhere("ghqCloneLayout", false, START + 2000) }, START + 2000);
    expect(target.settings.ghqCloneLayout).toBe(false);
    target.patch({ ghqCloneLayout: true }, START + 3000);
    target.patch({ everywhere: everywhere("ghqCloneLayout", false, START + 4000) }, START + 4000);
    expect(target.settings.ghqCloneLayout).toBe(true);

    // The same for an edit of the settings file.
    const edited = keepFileEdits(
      { ...target.settings, ghqCloneLayout: false },
      { machineId: "one", projects: new Map(), now: START + 5000 },
    );
    expect(edited.everywhere["ghqCloneLayout@machine:one"]).not.toHaveProperty("value");
  });

  it("carries a project's difference to its copy on another machine, above the machine's own", () => {
    const here = machine("here", {}, "project-here");
    const there = machine("there", { responseStreamingMode: "turn" }, "project-there");
    const mode = (target: typeof here, projectId: string) =>
      resolveProjectSettings(target.settings, ProjectId.make(projectId)).settings
        .responseStreamingMode;
    const entries = setEverywhereEntry(
      {},
      "responseStreamingMode",
      { kind: "project", key: PROJECT },
      "paragraph",
      { now: START },
    );
    for (const target of [here, there]) target.patch({ everywhere: entries });
    expect(mode(there, "project-there")).toBe("paragraph");
    expect(there.settings.responseStreamingMode).toBe("turn");

    here.patch(
      {
        projectSettingsOverrides: {
          [ProjectId.make("project-here")]: { responseStreamingMode: "turn" },
        },
      },
      START + 1000,
    );
    there.patch({ everywhere: here.settings.everywhere }, START + 1000);
    expect(mode(there, "project-there")).toBe("turn");

    // Deleting one copy is not a choice for the others.
    here.projects.clear();
    here.patch(
      { projectSettingsOverrides: { [ProjectId.make("project-here")]: null } },
      START + 2000,
    );
    there.patch({ everywhere: here.settings.everywhere }, START + 2000);
    expect(mode(there, "project-there")).toBe("turn");
  });

  it("keeps the intervals set everywhere when the profile changes", () => {
    const target = machine("one");
    const base = readServerSetting(target.settings, "automaticGitFetchInterval") as number;
    target.patch({
      everywhere: everywhere("automaticGitFetchInterval", 300_000, START, {}, base),
    });
    target.patch({
      everywhere: everywhere("backgroundActivityProfile", "battery-saver", START, {}, "balanced"),
    });
    expect(readServerSetting(target.settings, "automaticGitFetchInterval")).toBe(300_000);
    expect(target.settings.backgroundActivityProfile).toBe("battery-saver");
  });

  it("never drops what a machine has of its own to make room for others' entries", () => {
    const mode = "defaultRuntimeMode";
    const target = machine("one", { [mode]: "approval-required" });
    const own = `${mode}@machine:one`;
    target.patch({ everywhere: everywhere(mode, "full-access", START, {}, "auto") });
    const kept = target.settings.everywhere[own];
    expect(kept?.value).toBe("approval-required");
    target.patch({ everywhere: everywhere(mode, "auto", START + 1, target.settings.everywhere) });

    const flood = Object.fromEntries(
      Array.from({ length: 4_000 }, (_, index) => [
        `client.wordWrap@machine:${index}`,
        { value: true, setAt: "2026-12-24T12:00:02.000Z" },
      ]),
    );
    const older = everywhere("laterMessageHoldMinutes", 20, START + 1000, {}, 5);
    target.patch({ everywhere: { ...flood, ...older } }, START + 5000);
    expect(target.settings.laterMessageHoldMinutes).toBe(20);
    expect(target.settings.everywhere[own]).toEqual(kept);
    expect(target.settings[mode]).toBe("approval-required");

    // A full store still takes a newer value of what it holds, and a choice made on the machine.
    const later = everywhere(mode, "approval-required", START + 6000, target.settings.everywhere);
    target.patch({ everywhere: { [mode]: later[mode]! } }, START + 6000);
    expect(target.settings.everywhere[mode]?.value).toBe("approval-required");
    target.patch({ [mode]: "auto" }, START + 7000);
    expect(target.settings.everywhere[own]?.value).toBe("auto");
    expect(target.settings[mode]).toBe("auto");
  });

  it("ignores settings it does not know and values it cannot read", () => {
    const target = machine("one");
    target.patch({
      everywhere: {
        ...everywhere("environmentName", "all the same", START),
        ...everywhere("laterMessageHoldMinutes", "soon", START, {}, 5),
      },
    });
    expect(target.settings.environmentName).toBe("");
    expect(Object.keys(target.settings.everywhere)).toEqual(["laterMessageHoldMinutes"]);
    expect(target.settings.laterMessageHoldMinutes).toBe(5);
  });
});

it("finds what an ordinary patch changes, also inside a group, and shows a set value", () => {
  const before = DEFAULT_SERVER_SETTINGS;
  const after = applyServerSettingsPatch(before, {
    storageCleanup: { logsAfterDays: 14 },
    fallbackModelSelection: null,
    ghqCloneLayout: true,
  });
  expect(changedServerSettings(before, after)).toEqual([
    { setting: "ghqCloneLayout", value: true },
    { setting: "storageCleanup.logsAfterDays", value: 14 },
  ]);
  const shown = withServerSettings(before, (setting) =>
    setting === "storageCleanup.logsAfterDays" ? 14 : undefined,
  );
  expect(shown.storageCleanup.logsAfterDays).toBe(14);
  expect(shown.ghqCloneLayout).toBe(false);
});

it("lets a project's t3.json win over a value set everywhere, but not over one set before", () => {
  const file = { defaultThreadEnvMode: "worktree" as const };
  const projectId = ProjectId.make("project");
  const target = machine("one", { defaultThreadEnvMode: "local" });
  const mode = () =>
    resolveProjectSettings(target.settings, projectId, null, file).settings.defaultThreadEnvMode;
  expect(mode()).toBe("local");
  target.patch({ everywhere: everywhere("defaultThreadEnvMode", "local", START) });
  expect(mode()).toBe("worktree");
});

it("names a project the same on Linux and Windows", () => {
  const identity = (rootPath: string) => ({
    canonicalKey: PROJECT,
    locator: { source: "git-remote" as const, remoteName: "origin", remoteUrl: PROJECT },
    rootPath,
  });
  const projectId = ProjectId.make("project");
  expect(
    [
      { workspaceRoot: "/home/me/code", rootPath: "/home/me/code" },
      { workspaceRoot: "/home/me/code/apps/web", rootPath: "/home/me/code" },
      { workspaceRoot: "C:\\code\\apps\\web", rootPath: "C:\\code" },
    ].map(({ workspaceRoot, rootPath }) =>
      everywhereProjectKey({ projectId, workspaceRoot, repositoryIdentity: identity(rootPath) }),
    ),
  ).toEqual([PROJECT, `${PROJECT}//apps/web`, `${PROJECT}//apps/web`]);
});
