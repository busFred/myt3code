import {
  DEFAULT_SERVER_SETTINGS,
  type ServerSettings,
  ServerSettingsPatch,
} from "@t3tools/contracts/settings";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  type EverywhereSettings,
  MAX_WORKSPACE_ENTRIES,
} from "@t3tools/contracts/everywhereSettings";
import * as Schema from "effect/Schema";
import { expect, it } from "vite-plus/test";

import {
  isPowerEntry,
  EVERYWHERE,
  mergeEverywhere,
  newerEntries,
  setEverywhereEntry,
  settleEverywhere,
} from "./everywhereSettings.ts";
import {
  changeWorkspace,
  forgetThread,
  hasRoomForThreads,
  readWorkspaceRecords,
  removeWorkspace,
  writeWorkspace,
} from "./workspaces.ts";

const START = Date.parse("2026-12-24T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1_000;
const project = (key: string) => ({
  key,
  name: key,
  copies: [{ machine: EnvironmentId.make("pgx"), label: "pgx", projectId: ProjectId.make(key) }],
});
const created = writeWorkspace(
  {},
  {
    id: "one",
    name: "Settings redesign",
    projects: [project("github.com/me/app")],
    threads: new Set(["pgx/bell"]),
    hidden: new Set(["pgx/proxy"]),
  },
  START,
);
const decodePatch = Schema.decodeUnknownSync(ServerSettingsPatch);

/** What a server keeps of entries an app sends it. */
const onServer = (settings: ServerSettings, everywhere: EverywhereSettings, now: number) =>
  settleEverywhere(settings, settings, decodePatch({ everywhere }).everywhere, {
    machineId: "server",
    projects: new Map(),
    now,
  });

it("keeps both when one computer adds a project while another renames", () => {
  const added = changeWorkspace(
    created,
    "one",
    { kind: "project", project: project("github.com/me/skills") },
    START + 1,
  );
  const renamed = changeWorkspace(created, "one", { kind: "name", name: "Rev 4" }, START + 1);
  for (const [first, second] of [
    [added, renamed],
    [renamed, added],
  ] as const) {
    expect(readWorkspaceRecords(mergeEverywhere(first, second, START + 2))).toMatchObject([
      { name: "Rev 4", projects: [{ key: "github.com/me/app" }, { key: "github.com/me/skills" }] },
    ]);
  }
});

it("stays deleted when a computer that was off edits its old copy, until undone", () => {
  const deleted = removeWorkspace(created, "one", START + 1);
  expect(Object.keys(deleted)).toEqual(["workspace.one.deleted"]);
  const old = changeWorkspace(created, "one", { kind: "name", name: "Late" }, START + DAY);
  // Both ways, and again: what the old copy sends is spent, so nothing is passed around for ever.
  expect(mergeEverywhere(deleted, old, START + DAY)).toBe(deleted);
  expect(mergeEverywhere(old, deleted, START + DAY)).toEqual(deleted);

  const [workspace] = readWorkspaceRecords(created);
  const undone = writeWorkspace(deleted, workspace!, START + 2);
  const elsewhere = mergeEverywhere(deleted, newerEntries(undone, deleted), START + 3);
  expect(readWorkspaceRecords(elsewhere)).toEqual([workspace]);
});

it("reaches a server, and goes on to other machines like a setting without power", () => {
  const server = onServer(DEFAULT_SERVER_SETTINGS, created, START);
  expect(server.everywhere).toEqual(created);
  expect(Object.keys(server.everywhere).some(isPowerEntry)).toBe(false);
  const unknown = { "workspace.one.command@item:x": { value: "rm", setAt: START_TEXT } };
  expect(() => decodePatch({ everywhere: unknown })).toThrow();
  const machineValue = { "workspace.one.name@machine:x": { value: "rm", setAt: START_TEXT } };
  expect(onServer(server, machineValue, START).everywhere).toEqual(created);
});

const START_TEXT = "2026-12-24T12:00:00.000Z";

it("leaves out hidden threads past the limit, never a name, a project or a setting", () => {
  let entries = setEverywhereEntry(created, "client.wordWrap", EVERYWHERE, true, { now: START });
  for (let index = 0; index < MAX_WORKSPACE_ENTRIES + 50; index += 1) {
    entries = changeWorkspace(
      entries,
      "one",
      { kind: "hidden", item: `pgx/${index}` },
      START + 1 + index,
    );
  }
  expect(hasRoomForThreads(created, 1)).toBe(true);
  expect(hasRoomForThreads(entries, 1)).toBe(false);
  const kept = mergeEverywhere({}, entries, START + DAY);
  // The rest is kept free for what is done on that machine itself.
  expect(Object.keys(kept)).toHaveLength((MAX_WORKSPACE_ENTRIES * 7) / 8 + 1);
  expect(kept["client.wordWrap"]?.value).toBe(true);
  const [workspace] = readWorkspaceRecords(kept);
  expect(workspace).toMatchObject({ name: "Settings redesign", projects: [{}] });
  expect(workspace?.hidden.has("pgx/0")).toBe(false);
  expect(workspace?.hidden.has(`pgx/${MAX_WORKSPACE_ENTRIES + 49}`)).toBe(true);

  const later = changeWorkspace(kept, "one", { kind: "name", name: "Renamed" }, START + DAY);
  const [renamed] = readWorkspaceRecords(mergeEverywhere(kept, later, START + DAY));
  expect(renamed).toMatchObject({ name: "Renamed", hidden: workspace?.hidden });
});

it("drops a deleted thread, and later the mark that it was there", () => {
  const forgotten = forgetThread(created, "pgx/proxy", START + 1);
  expect(readWorkspaceRecords(forgotten)[0]?.hidden.size).toBe(0);
  expect(readWorkspaceRecords(mergeEverywhere(forgotten, created, START + 2))[0]?.hidden.size).toBe(
    0,
  );
  const later = changeWorkspace(
    forgotten,
    "one",
    { kind: "name", name: "Later" },
    START + 100 * DAY,
  );
  const merged = mergeEverywhere(forgotten, later, START + 100 * DAY);
  expect(merged["workspace.one.hidden@item:pgx/proxy"]).toBeUndefined();
});
