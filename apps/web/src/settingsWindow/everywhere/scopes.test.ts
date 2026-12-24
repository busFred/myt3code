import { DEFAULT_SERVER_SETTINGS, EnvironmentId, type ServerSettings } from "@t3tools/contracts";
import { mSource } from "gt-react";
import { describe, expect, it } from "vite-plus/test";

import { differentForText, type EverywhereMachine, settingPlaces } from "./scopes";

const SETTING = "laterMessageHoldMinutes";
const setAt = "2026-12-24T12:00:00.000Z";

const machine = (
  id: string,
  minutes: number | null,
  keepsEverywhere = true,
): EverywhereMachine => ({
  id: EnvironmentId.make(id),
  label: id,
  settings:
    minutes === null
      ? null
      : ({ ...DEFAULT_SERVER_SETTINGS, laterMessageHoldMinutes: minutes } as ServerSettings),
  keepsEverywhere,
});

describe("settingPlaces", () => {
  it.each([
    {
      name: "before anyone set it, the common value counts and others differ",
      entries: {},
      machines: [machine("a", 10), machine("b", 5), machine("c", 5), machine("off", null)],
      everywhere: 5,
      differentFor: ["a"],
    },
    {
      name: "in a tie this computer's value counts",
      entries: {},
      machines: [machine("a", 10), machine("here", 5)],
      everywhere: 5,
      differentFor: ["a"],
    },
    {
      name: "once set, only chosen differences and older versions differ",
      entries: {
        [SETTING]: { value: 20, setAt },
        [`${SETTING}@machine:off`]: { value: 30, setAt },
        [`${SETTING}@machine:b`]: { setAt },
      },
      machines: [machine("a", 5), machine("b", 5), machine("old", 5, false), machine("off", null)],
      everywhere: 20,
      differentFor: ["old", "off"],
    },
    {
      name: "a single machine never differs from itself",
      entries: {
        [SETTING]: { value: 20, setAt },
        [`${SETTING}@machine:here`]: { value: 30, setAt },
      },
      machines: [machine("here", 30)],
      everywhere: 30,
      differentFor: [],
    },
  ])("$name", ({ entries, machines, everywhere, differentFor }) => {
    const places = settingPlaces({
      setting: SETTING,
      entries,
      machines,
      projects: [],
      hereId: "here",
    });
    expect(places.everywhere).toBe(everywhere);
    expect(places.differentFor).toEqual(differentFor);
  });

  it("shows a value from t3.json as the project's until the project gets its own", () => {
    const project = { key: "p", label: "comsipp", own: { value: "local", fromFile: true } };
    const places = (entries: Parameters<typeof settingPlaces>[0]["entries"]) =>
      settingPlaces({
        setting: "defaultThreadEnvMode",
        entries,
        machines: [machine("here", 5)],
        projects: [project],
        hereId: "here",
      }).projects[0];
    expect(places({})).toMatchObject({ value: "local", fromFile: true });
    expect(
      places({ "defaultThreadEnvMode@project:p": { value: "worktree", setAt } }),
    ).toMatchObject({ value: "worktree", fromFile: false });
  });
});

it("shortens a long list of differences", () => {
  expect(differentForText([])).toBeNull();
  const text = (names: string[]) => mSource(differentForText(names) ?? "");
  expect(text(["comsipp", "pgx"])).toBe("Different for comsipp and pgx");
  expect(text(["comsipp", "pgx", "a", "b"])).toBe("Different for comsipp, pgx and 2 more");
});
