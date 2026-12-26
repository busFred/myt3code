import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { PluginName, type PluginUpdated, type SkillSendFile } from "@t3tools/contracts/agentFiles";
import * as Schema from "effect/Schema";
import { mSource } from "gt-react";
import { expect, it } from "vite-plus/test";

import {
  answeredSend,
  fileNote,
  findSend,
  isOpen,
  isStillUnsent,
  leftSend,
  OpenSend,
  pushedSend,
  refusedSend,
  shownPaths,
  startedSend,
  unclearSend,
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
const decodeSend = Schema.decodeSync(OpenSend);
let sendCount = 0;
const start = (sends: ReadonlyArray<OpenSend>, plugins: OpenSend["plugins"]) =>
  startedSend(
    sends,
    {
      id: `send ${(sendCount += 1)}`,
      marketplace: "tools",
      source: desk!,
      folder: "/repo",
      host: "GitHub",
      files: [],
      plugins,
    },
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
    send = answeredSend(send, send, machine, { plugins: [updated("alpha")], detail: null });
  }
  expect(waiting(send)).toEqual([[attic, ["alpha"]]]);

  const beta = [plugin("beta")];
  const next = only(start([send], beta));
  // Nothing is asked of a machine before the push is known to have worked.
  expect(waiting(next)).toEqual([]);
  // Refused, only the earlier one is still owed.
  const refused = refusedSend(next, "No");
  // Also when its screen is left without Done, or the window closes.
  expect(isOpen(refused)).toBe(true);
  expect(waiting(refused)).toEqual([[attic, ["alpha"]]]);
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

it("takes no answer to an earlier send for the one that began since", () => {
  const first = [plugin("alpha", "1.10.0")];
  const second = [plugin("alpha", "1.11.0")];
  const earlier = pushedSend(only(start([], first)), { host: "GitHub", plugins: first });
  const answer = { plugins: [updated("alpha")], detail: null };
  const sending = only(start([earlier], second));
  const later = pushedSend(answeredSend(sending, earlier, desk!, answer), {
    host: "GitHub",
    plugins: second,
  });
  expect(answeredSend(later, earlier, desk!, answer)).toEqual(later);
  expect(answeredSend(later, earlier, desk!, "It failed")).toEqual(later);
  expect(waitingMachines(later)).toHaveLength(3);

  // A machine that had answered by then is asked again.
  const done = answeredSend(sending, sending, desk!, answer);
  expect(waitingMachines(pushedSend(done, { host: "GitHub", plugins: second }))).toHaveLength(3);

  // What a machine is still owed is measured by what was pushed, not by what was refused.
  const refused = refusedSend(sending, "No");
  expect(answeredSend(refused, refused, desk!, answer).machines[0]?.state).toBe("done");
});

it("still asks machines for a push that may have arrived before its file changed again", () => {
  const alpha = [plugin("alpha", "1.10.0")];
  const unclear = unclearSend(only(start([], alpha)), "Closed while sending");
  const everyone = [desk, laptop, attic].map((machine) => [machine, ["alpha"]]);
  expect(waiting(unclear)).toEqual(everyone);
  expect(waiting(leftSend(unclear)!)).toEqual(everyone);
  // It may not have arrived, so an older version is no failure.
  const older = { plugins: [updated("alpha", { version: "1.9.0" })], detail: null };
  expect(answeredSend(unclear, unclear, desk!, older).machines[0]?.state).toBe("done");
  // A send that starts before the end of the last one is known asks for that one too.
  expect(only(start([only(start([], alpha))], [])).machines[0]?.plugins).toEqual(["alpha"]);
});

it("reads sends that an older version stored", () => {
  const { id: _id, owed: _owed, ...older } = only(start([], [plugin("alpha", "1.10.0")]));
  expect(decodeSend(older)).toEqual(older);
  const answered = answeredSend({ ...older, phase: "pushed" }, {}, desk!, "It failed");
  expect(answered.machines[0]?.state).toBe("failed");
});

it("counts a ticked file as not sent when it changed again meanwhile", () => {
  const send = { ...only(start([], [])), files: [{ path: "a.md", id: "as it was ticked" }] };
  expect(isStillUnsent(send, { commits: 0, files: [{ path: "a.md" }] })).toBe(true);
  expect(isStillUnsent(send, { commits: 0, files: [{ path: "b.md" }] })).toBe(false);
  expect(isStillUnsent(send, { commits: 1, files: [] })).toBe(true);
});

const file = (path: string, over: Partial<SkillSendFile> = {}): SkillSendFile => ({
  path,
  id: path,
  change: "changed",
  editedHere: false,
  versionOf: [],
  isPartlyStaged: false,
  ...over,
});

it("says that a file that goes along by itself was changed by something else", () => {
  const text = fileNote(file("plugin.json"), "alpha", mSource);
  expect(text).toContain("changed outside T3 Code");
  expect(text).toContain("goes along");
});

it("shows different files differently", () => {
  const files = [
    file("plugins/alpha/skills/x", { plugin: "alpha", inPlugin: "skills/x" }),
    file("plugins/alpha/x", { plugin: "alpha", inPlugin: "x" }),
    file("alpha/x"),
    file("plugins/alpha/skills/y", { plugin: "alpha", inPlugin: "skills/y" }),
  ];
  const shown = shownPaths(files);
  expect(new Set(shown.values()).size).toBe(files.length);
  expect(shown.get("plugins/alpha/skills/y")).toBe("alpha / y");
});

it("calls a machine done only when it has what was sent", () => {
  const alpha = [plugin("alpha", "1.10.0")];
  const send = pushedSend(only(start([], alpha)), { host: "GitHub", plugins: alpha });
  const stateAfter = (over: Partial<PluginUpdated>) =>
    answeredSend(send, send, desk!, { plugins: [updated("alpha", over)], detail: null }).machines[0]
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
