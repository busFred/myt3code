import { EnvironmentId, PluginName, type PluginUpdated } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import {
  answeredSend,
  findSend,
  isOpen,
  leftSend,
  type OpenSend,
  pushedSend,
  startedSend,
  waitingMachines,
  withoutMachines,
} from "./openSends";

const [desk, laptop, attic] = ["desk", "laptop", "attic"].map((name) => EnvironmentId.make(name));
const plugin = (name: string, version: string | null = null) => ({
  name: PluginName.make(name),
  version,
});
const machines = [desk!, laptop!, attic!].map((environmentId) => ({
  environmentId,
  label: environmentId,
}));
const start = (sends: ReadonlyArray<OpenSend>, plugins: OpenSend["plugins"]) =>
  startedSend(
    sends,
    { marketplace: "tools", source: desk!, folder: "/repo", host: "GitHub", files: [], plugins },
    machines,
  );
const only = (sends: ReadonlyArray<OpenSend>) => findSend(sends, "tools")!;
const updated = (name: string, over: Partial<PluginUpdated> = {}): PluginUpdated => ({
  name,
  claude: "updated",
  version: "1.10.0",
  codex: "updated",
  ...over,
});
const waiting = (send: OpenSend) =>
  waitingMachines(send).map(({ environmentId, plugins }) => [environmentId, [...plugins]]);

it("keeps what a machine that was off still has to get, through later sends", () => {
  const alpha = [plugin("alpha", "1.10.0")];
  let send = pushedSend(only(start([], alpha)), { host: "GitHub", plugins: alpha });
  for (const machine of [desk!, laptop!]) {
    send = answeredSend(send, machine, { plugins: [updated("alpha")], detail: null });
  }
  expect(waiting(send)).toEqual([[attic, ["alpha"]]]);

  const beta = [plugin("beta")];
  const next = only(start([send], beta));
  // Nothing is asked of a machine before the push is known to have worked.
  expect(waiting(next)).toEqual([]);
  // Refused, only the earlier one is still owed.
  const refused: OpenSend = { ...next, phase: "refused", error: "No" };
  expect(waiting(leftSend(refused)!)).toEqual([[attic, ["alpha"]]]);
  expect(only(start([refused], beta)).machines.at(-1)?.plugins).toEqual(["alpha"]);
  const pushed = pushedSend(next, { host: "GitHub", plugins: beta });
  expect(waiting(pushed)).toEqual([
    [desk, ["beta"]],
    [laptop, ["beta"]],
    [attic, ["alpha", "beta"]],
  ]);
  expect(pushed.plugins).toEqual([...beta, ...alpha]);

  const isAttic = (id: EnvironmentId) => id === attic;
  expect(waitingMachines(withoutMachines(pushed, isAttic)!)).toHaveLength(2);
  expect(withoutMachines(pushed, () => true)).toBeNull();
});

it("calls a machine done only when it has what was sent", () => {
  const alpha = [plugin("alpha", "1.10.0")];
  const send = pushedSend(only(start([], alpha)), { host: "GitHub", plugins: alpha });
  const stateAfter = (over: Partial<PluginUpdated>) =>
    answeredSend(send, desk!, { plugins: [updated("alpha", over)], detail: null }).machines[0]
      ?.state;
  expect(stateAfter({})).toBe("done");
  expect(stateAfter({ version: "1.11.0" })).toBe("done");
  expect(stateAfter({ version: "1.9.0" })).toBe("failed");
  expect(stateAfter({ claude: "missing", version: null, codex: "missing" })).toBe("done");
  expect(stateAfter({ codex: "edited" })).toBe("done");
  expect(stateAfter({ codex: "busy" })).toBe("waiting");
  expect(stateAfter({ claude: "failed" })).toBe("failed");
});

it("has nothing to do on machines when no plugin was in what was sent", () => {
  expect(isOpen(pushedSend(only(start([], [])), { host: "GitHub", plugins: [] }))).toBe(false);
});
