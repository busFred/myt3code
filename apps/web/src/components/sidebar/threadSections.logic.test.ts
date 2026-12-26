import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadFixture } from "../../test-fixtures";
import { placeThreadsInSections } from "./threadSections.logic";

type Overrides = Parameters<typeof makeThreadFixture>[0] & { readonly machine?: string };

function thread(id: string, tag: string | null, { machine = "laptop", ...rest }: Overrides = {}) {
  const shell = makeThreadFixture({
    id: ThreadId.make(id),
    environmentId: EnvironmentId.make(machine),
    projectId: ProjectId.make(`project-${id}`),
    ...rest,
  });
  return tag === null ? shell : { ...shell, source: { ...shell.source, tags: ["other", tag] } };
}

function place(
  threads: ReturnType<typeof thread>[],
  overrides: Partial<Parameters<typeof placeThreadsInSections>[0]> = {},
) {
  const placement = placeThreadsInSections({
    threads,
    delegatedUnderParent: new Set(),
    scopedProjectKeys: null,
    allMachinesLoaded: true,
    clockKey: 0,
    ...overrides,
  });
  const ids = (listed: readonly { readonly id: string }[]) => listed.map(({ id }) => id);
  return {
    listed: ids(placement.threads),
    sections: Object.fromEntries(
      [...placement.sectionsByOwner].map(([owner, sections]) => [
        owner,
        sections.map(({ name, open, settled }) => [name, ids(open), ids(settled)]),
      ]),
    ),
  };
}
const key = (id: string, machine = "laptop") =>
  scopedThreadKey(scopeThreadRef(EnvironmentId.make(machine), ThreadId.make(id)));

describe("placeThreadsInSections", () => {
  it("lists threads under their owner only, across projects and machines, and folds settled ones", () => {
    const owner = thread("owner", "section:app");
    expect(
      place([
        owner,
        thread("plain", null),
        thread("lead", "section:app/Area leads"),
        thread("remote-lead", "section:app/Area leads", {
          machine: "desktop",
          createdAt: "2025-01-01T00:00:00.000Z",
          pinnedAt: "2026-01-02T00:00:00.000Z",
        }),
        thread("done", "section:app/Area leads", {
          settledOverride: "settled",
          settledAt: "2026-01-02T00:00:00.000Z",
        }),
        thread("talk", "section:app/Discussions / ideas"),
        thread("elsewhere", "section:web/Area leads"),
      ]),
    ).toEqual({
      listed: ["owner", "plain", "elsewhere"],
      sections: {
        [key("owner")]: [
          ["Area leads", expect.toSatisfy((ids) => ids.length === 2), ["done"]],
          ["Discussions / ideas", ["talk"], []],
        ],
      },
    });
  });

  it("prefers an owner on the thread's own machine, then the oldest", () => {
    const at = (year: number) => ({ createdAt: `${year}-01-01T00:00:00.000Z` });
    expect(
      place([
        thread("newer", "section:app", at(2026)),
        thread("older", "section:app", at(2025)),
        thread("oldest", "section:app", { ...at(2024), machine: "desktop" }),
        thread("local", "section:app/Leads"),
        thread("far", "section:app/Leads", { machine: "phone" }),
      ]).sections,
    ).toEqual({
      [key("older")]: [["Leads", ["local"], []]],
      [key("oldest", "desktop")]: [["Leads", ["far"], []]],
    });
  });

  it.each([
    ["settled", { settledOverride: "settled", settledAt: "2026-01-02T00:00:00.000Z" }, null],
    ["archived", { archivedAt: "2026-01-02T00:00:00.000Z" }, null],
    ["snoozed", { snoozedUntil: "2999-01-01T00:00:00.000Z" }, null],
    ["outside the shown project", {}, new Set(["laptop:project-lead"])],
  ] as const)("returns threads to the list while their owner is %s", (_case, owner, scope) => {
    const result = place(
      [thread("owner", "section:app", owner), thread("lead", "section:app/Leads")],
      { scopedProjectKeys: scope },
    );
    expect(result.listed).toContain("lead");
    expect(result.sections).toEqual({});
  });

  it("holds back a thread whose owner may still load, instead of moving it later", () => {
    const threads = [thread("lead", "section:app/Leads"), thread("plain", null)];
    expect(place(threads, { allMachinesLoaded: false }).listed).toEqual(["plain"]);
    expect(place(threads).listed).toEqual(["lead", "plain"]);
  });
});
