import { AuthSessionId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { at, env, link, linkSession, session, source } from "./fixtures.testkit";
import {
  buildMachineList,
  type ClientRow,
  type ComputerRow,
  type MachineList,
  suggestComputer,
} from "./machineList";

const clients = (list: MachineList) =>
  list.rows.filter((row): row is ClientRow => row.type === "client");
const computer = (list: MachineList, name: string) =>
  list.rows.find(
    (row): row is ComputerRow => row.type === "computer" && row.environmentId === env(name),
  );

describe("buildMachineList", () => {
  it("shows one phone for its key on every machine, and one row per keyless sign-in", () => {
    const phone = { client: { label: "Phone", deviceType: "mobile" as const } };
    const list = buildMachineList({
      said: {},
      sources: [
        source("tower", [session("a", { ...phone, proofKeyThumbprint: "k" }), session("b", phone)]),
        source("pgx", [session("c", { ...phone, proofKeyThumbprint: "k" }), session("d", phone)]),
      ],
    });
    expect(clients(list).map(({ device }) => device.places.length)).toEqual([2, 1, 1]);
  });

  it("puts a client under a computer only when proven, or when the user said so", () => {
    const sources = [
      source(
        "tower",
        [
          session("own", { subject: "desktop-bootstrap", method: "bearer-access-token" }),
          session("slate app", { proofKeyThumbprint: "other" }),
        ],
        { thisComputer: true },
      ),
      source("pgx", [session("mine", { current: true, proofKeyThumbprint: "mine" })]),
      source("slate", []),
    ];
    const plain = buildMachineList({ said: {}, sources });
    expect(computer(plain, "tower")?.clients.map(({ device, by }) => [device.name, by])).toEqual([
      ["own", "proven"],
      ["mine", "proven"],
    ]);
    // Its name mentions slate, which proves nothing.
    expect(clients(plain).map(({ device }) => device.name)).toEqual(["slate app"]);

    const told = buildMachineList({ said: { "key:other": env("slate") }, sources });
    expect(clients(told)).toEqual([]);
    expect(computer(told, "slate")?.clients.map(({ by }) => by)).toEqual(["said"]);
  });

  it("shows this browser once, though its sign-ins share no key", () => {
    const list = buildMachineList({
      said: {},
      sources: [
        source("a", [session("cookie", { current: true, method: "browser-session-cookie" })]),
        source("b", [session("keyed", { current: true, proofKeyThumbprint: "me" })]),
        source("c", [session("older", { proofKeyThumbprint: "me" })]),
      ],
    });
    expect(clients(list).map(({ device }) => [device.thisClient, device.places.length])).toEqual([
      [true, 3],
    ]);
  });

  it("keeps an approved T3 Connect device without a session in the list", () => {
    const list = buildMachineList({
      said: {},
      sources: [
        source("tower", [], {
          access: {
            pairingLinks: [],
            clientSessions: [],
            connectDevices: [{ proofKeyThumbprint: "c", verificationCode: "AAAA", approvedAt: at }],
          },
        }),
      ],
    });
    expect(clients(list)).toHaveLength(1);
  });

  it("lists link sign-ins no reachable machine claims, and marks limited clients", () => {
    const list = buildMachineList({
      said: {},
      sources: [
        source("tower", [
          linkSession("claimed", "pgx"),
          linkSession("lost", "quill"),
          session("reader", { scopes: ["orchestration:read"] }),
          session("ChatGPT", { subject: "mcp-client" }),
        ]),
        source("pgx", [], {
          links: [link("tower", { peerSessionId: AuthSessionId.make("claimed") }), link("t480sw")],
        }),
      ],
    });
    expect(
      list.unclaimedLinks.map(({ session: { sessionId }, saysFrom }) => [sessionId, saysFrom]),
    ).toEqual([["lost", "quill"]]);
    expect(list.outsideAgents.map(({ name }) => name)).toEqual(["ChatGPT"]);
    expect(clients(list).map(({ limited }) => limited)).toEqual([true]);
    expect(computer(list, "t480sw")?.saved).toBe(false);
  });
});

describe("suggestComputer", () => {
  const computers = ["bench", "bench-i7", "slate"].map((name) => ({
    environmentId: env(name),
    name,
  }));
  const guess = (label: string, phone = false) =>
    suggestComputer(
      {
        phone,
        places: [
          {
            environmentId: env("tower"),
            limited: false,
            session: session("s", { client: { label, deviceType: "desktop" } }),
          },
        ],
      },
      computers,
    );

  it("goes by the pairing machine or a mentioned name, and never for a phone", () => {
    expect(guess("T3 Code Desktop · via slate")).toBe(env("slate"));
    expect(guess("bench-i7 app")).toBe(env("bench-i7"));
    expect(guess("bench or slate")).toBeNull();
    expect(guess("Firefox on Linux")).toBeNull();
    expect(guess("Phone · via slate", true)).toBeNull();
  });
});
