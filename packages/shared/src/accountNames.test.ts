import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { EverywhereSettings } from "@t3tools/contracts/everywhereSettings";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { UsageLimitSourceId } from "@t3tools/contracts/usageLimitSourceId";
import * as Schema from "effect/Schema";
import { expect, it } from "vite-plus/test";

import { setAccountName } from "./accountNames.ts";
import { mergeEverywhere } from "./everywhereSettings.ts";
import { collectLimitAccounts, type LimitPresentations } from "./usageLimits.ts";

const isEverywhereSettings = Schema.is(EverywhereSettings);
const now = Date.parse("2026-12-24T12:00:00.000Z");
const codex = ProviderDriverKind.make("codex");
const usageLimits = {
  checkedAt: "2026-12-24T11:00:00.000Z",
  windows: [{ id: "weekly", kind: "weekly", label: "Weekly", usedPercent: 40 }],
} as const;
const hub = (machine: string, accounts: ReadonlyArray<Record<string, string>>) =>
  [
    EnvironmentId.make(machine),
    {
      entry: { target: { label: machine } },
      serverConfig: {
        providers: [],
        usageLimitSources: [
          {
            id: UsageLimitSourceId.make("hub"),
            kind: "cliproxy" as const,
            label: "Hub",
            endpoint: "https://hub.example.com",
            checkedAt: usageLimits.checkedAt,
            accounts: accounts.map((account) => ({
              id: account.email ?? "",
              driver: codex,
              usageLimits,
              ...account,
            })),
          },
        ],
      },
    },
  ] as const;
const a = { email: "a@example.com" };
const b = { email: "b@example.com" };
const nameless = { id: "codex-team.json" };
const shown = (presentations: LimitPresentations, names: EverywhereSettings) =>
  collectLimitAccounts(presentations, names).map(({ email, displayName }) => [email, displayName]);

it("keeps each account's name on every machine, whatever order a hub lists them in", () => {
  const first = new Map([hub("one", [a, b, nameless])]);
  const [accountA, , accountC] = collectLimitAccounts(first);
  let names = setAccountName({}, accountA!.naming!, "Work", now);
  names = setAccountName(names, accountC!.naming!, "Team", now);
  // As a server or app takes them.
  expect(isEverywhereSettings(names)).toBe(true);
  const elsewhere = mergeEverywhere({}, names, now);

  expect(shown(new Map([hub("two", [nameless, b, a])]), elsewhere)).toEqual([
    [undefined, "Team"],
    ["b@example.com", null],
    ["a@example.com", "Work"],
  ]);
  const cleared = setAccountName(elsewhere, accountA!.naming!, " ", now);
  expect(shown(first, cleared)[0]).toEqual(["a@example.com", null]);
});

it("shows the name an account has on its machine before the one from everywhere", () => {
  const provider = (displayName: string) =>
    ({
      driver: codex,
      instanceId: ProviderInstanceId.make("codex"),
      displayName,
      enabled: true,
      installed: true,
      auth: { status: "authenticated", email: a.email },
      usageLimits,
    }) as unknown as ServerProvider;
  const on = (displayName: string): LimitPresentations =>
    new Map([
      [
        EnvironmentId.make("one"),
        {
          entry: { target: { label: "one" } },
          serverConfig: { providers: [provider(displayName)] },
        },
      ],
    ]);
  const names = setAccountName({}, collectLimitAccounts(on("Codex"))[0]!.naming!, "Shared", now);
  expect(shown(on("Codex"), names)).toEqual([["a@example.com", "Shared"]]);
  expect(shown(on("Mine"), names)).toEqual([["a@example.com", "Mine"]]);
});

it("keeps a hub's new name after the machine that knew its workspace is gone", () => {
  const machine = (workspaceId: string) =>
    [
      EnvironmentId.make(workspaceId),
      {
        entry: { target: { label: workspaceId } },
        serverConfig: {
          providers: [
            {
              driver: codex,
              instanceId: ProviderInstanceId.make("codex"),
              displayName: "Codex",
              enabled: true,
              installed: true,
              auth: { status: "authenticated", email: a.email, workspaceId },
              usageLimits,
            } as unknown as ServerProvider,
          ],
        },
      },
    ] as const;
  type Presentation = LimitPresentations extends ReadonlyMap<infer K, infer V> ? [K, V] : never;
  const alone: LimitPresentations = new Map([hub("one", [a])]);
  const together: LimitPresentations = new Map<Presentation[0], Presentation[1]>([
    hub("one", [a]),
    machine("team"),
  ]);
  const old = setAccountName({}, collectLimitAccounts(alone)[0]!.naming!, "Old", now);
  for (const before of [old, {}]) {
    const [row, ...others] = collectLimitAccounts(together, before);
    expect(others).toEqual([]);
    const names = setAccountName(before, row!.naming!, "New", now + 1);
    expect(shown(alone, names)).toEqual([["a@example.com", "New"]]);
  }
  // A workspace of its own does not name the login, which others can use too.
  const [own] = collectLimitAccounts(new Map([machine("team")]));
  const names = setAccountName({}, own!.naming!, "Team", now);
  expect(shown(new Map([machine("other")]), names)).toEqual([["a@example.com", "Codex"]]);
});
