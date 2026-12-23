import { render, fakeTimers } from "../../../test/render";
import {
  AuthFilesystemWriteScope,
  type AuthSessionState,
  EnvironmentId,
  ProjectWriteFileError,
} from "@t3tools/contracts";
import { Cause } from "effect";
import { AsyncResult } from "effect/reactivity";
import { StrictMode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

const { runAtomCommand, getUnsavedFile, sessionState, draftBase } = vi.hoisted(() => ({
  draftBase: { value: undefined as string | undefined },
  runAtomCommand: vi.fn(),
  getUnsavedFile: vi.fn(),
  sessionState: { atom: null as unknown },
}));
vi.mock(import("@t3tools/client-runtime/state/runtime"), async (original) => ({
  ...(await original()),
  runAtomCommand: runAtomCommand as never,
}));
// The real session atom boots the connection runtime, whose endless discovery poll
// would keep vi.runAllTimersAsync from ever draining once its timers are faked.
vi.mock(import("~/state/session"), async (original) => {
  const actual = await original();
  const reactivity = await import("effect/reactivity");
  const sessionAtom = reactivity.Atom.make(reactivity.AsyncResult.initial<AuthSessionState>());
  sessionState.atom = sessionAtom;
  return {
    ...actual,
    environmentSession: { ...actual.environmentSession, sessionStateAtom: () => sessionAtom },
    readEnvironmentScope: () => true,
  };
});
vi.mock(import("./projectFilesQueryState"), async (original) => ({
  ...(await original()),
  confirmProjectFileQueryData: () => true,
  getDraftBase: () => draftBase.value,
  getUnsavedProjectFileQueryData: getUnsavedFile,
}));

import { toastManager } from "~/components/ui/toast";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { changeFileSaveSession, useFileSaveSession } from "./fileSaveSessions";

const target = {
  environmentId: EnvironmentId.make("file-save-sessions-browser"),
  cwd: "/workspace",
  relativePath: "README.md",
};
const onPendingChange = vi.fn();

// The editor and rendered-markdown surfaces are different component types, so
// switching between them unmounts one session holder and mounts another.
function EditorSurface() {
  useFileSaveSession({ ...target }, onPendingChange);
  return <div>editor</div>;
}
function MarkdownSurface() {
  useFileSaveSession({ ...target }, onPendingChange);
  return <div>markdown</div>;
}

describe("file save sessions in React", () => {
  it("writes a pending draft once when the file switches surfaces under StrictMode", async () => {
    let finishWrite = () => {};
    runAtomCommand.mockReset().mockImplementation(
      () =>
        new Promise((resolve) => {
          finishWrite = () => resolve(AsyncResult.success(undefined));
        }),
    );
    getUnsavedFile.mockReset().mockReturnValue(null);
    await using screen = await render(
      <StrictMode>
        <EditorSurface />
      </StrictMode>,
      { router: false }, // no routes involved; the surfaces are bare effect hosts
    );
    using _timers = fakeTimers();
    // An edit lands in the query cache, unconfirmed until its write settles.
    getUnsavedFile.mockReturnValue({ contents: "draft" });
    changeFileSaveSession(target, "draft");

    await screen.rerender(
      <StrictMode>
        <MarkdownSurface />
      </StrictMode>,
    );
    finishWrite();
    getUnsavedFile.mockReturnValue(null);
    await vi.runAllTimersAsync();

    expect(runAtomCommand.mock.calls.map(([, , request]) => request)).toEqual([
      {
        environmentId: target.environmentId,
        input: { cwd: "/workspace", relativePath: "README.md", contents: "draft" },
      },
    ]);
    expect(onPendingChange).toHaveBeenLastCalledWith("README.md", false);
  });

  it("writes a draft that failed while disconnected once the environment reconnects", async () => {
    const session = {
      authenticated: true,
      permissions: [AuthFilesystemWriteScope],
    } as unknown as AuthSessionState;
    const sessionAtom = sessionState.atom as Parameters<typeof appAtomRegistry.set>[0];
    appAtomRegistry.set(sessionAtom, AsyncResult.success(session));
    runAtomCommand
      .mockReset()
      .mockResolvedValueOnce(AsyncResult.failure(Cause.fail("host is not connected")))
      .mockResolvedValue(AsyncResult.success(undefined));
    getUnsavedFile.mockReset().mockReturnValue(null);
    await using _screen = await render(<EditorSurface />, { router: false });
    using _timers = fakeTimers();

    // The socket is down, but the last session state still grants write access.
    appAtomRegistry.set(sessionAtom, AsyncResult.waiting(AsyncResult.success(session)));
    getUnsavedFile.mockReturnValue({ contents: "- jam" });
    changeFileSaveSession(target, "- jam");
    await vi.runAllTimersAsync();
    expect(runAtomCommand).toHaveBeenCalledOnce();

    // Reconnecting fetches the same grant again; the unsaved draft must be written.
    appAtomRegistry.set(sessionAtom, AsyncResult.success(session));
    await vi.runAllTimersAsync();

    expect(runAtomCommand.mock.calls.map(([, , request]) => request.input.contents)).toEqual([
      "- jam",
      "- jam",
    ]);
    expect(onPendingChange).toHaveBeenLastCalledWith("README.md", false);
  });

  describe("of a file outside the project", () => {
    const host = { ...target, relativePath: "/etc/hosts" };
    const refused = (failure: "changed_on_disk" | "operation_failed") =>
      AsyncResult.failure(
        Cause.fail(
          new ProjectWriteFileError({ cwd: host.cwd, relativePath: host.relativePath, failure }),
        ),
      );
    const answerLost = AsyncResult.failure(Cause.interrupt());
    /** A server holding `disk`, which refuses a save that did not start from it. */
    const serve = (state: { disk: string }, answer: (contents: string) => unknown) =>
      runAtomCommand.mockReset().mockImplementation(async (_registry, _command, { input }) => {
        if (input.previousContents !== state.disk) return refused("changed_on_disk");
        return answer(input.contents);
      });
    function OutsideFile({ file = host }) {
      useFileSaveSession(file, onPendingChange);
      return null;
    }

    it("goes on from a save whose answer was lost", async () => {
      const state = { disk: "base" };
      serve(state, (contents) => {
        const lost = state.disk === "base";
        state.disk = contents;
        return lost ? answerLost : AsyncResult.success(undefined);
      });
      getUnsavedFile.mockReset().mockReturnValue(null);
      await using _screen = await render(<OutsideFile />, { router: false });
      using _timers = fakeTimers();
      draftBase.value = "base";
      changeFileSaveSession(host, "first");
      await vi.runAllTimersAsync();
      expect(state.disk).toBe("first");
      changeFileSaveSession(host, "first and second");
      await vi.runAllTimersAsync();

      expect(state.disk).toBe("first and second");
      expect(onPendingChange).toHaveBeenLastCalledWith("/etc/hosts", false);
    });

    it("keeps a version that only matches a save the server refused", async () => {
      const state = { disk: "base" };
      serve(state, () => refused("operation_failed"));
      getUnsavedFile.mockReset().mockReturnValue(null);
      await using _screen = await render(<OutsideFile />, { router: false });
      using _timers = fakeTimers();
      draftBase.value = "base";
      changeFileSaveSession(host, "same text");
      await vi.runAllTimersAsync();
      // Another program writes that text itself, and the file can be written again.
      state.disk = "same text";
      serve(state, (contents) => {
        state.disk = contents;
        return AsyncResult.success(undefined);
      });
      changeFileSaveSession(host, "mine");
      await vi.runAllTimersAsync();

      expect(state.disk).toBe("same text");
    });

    it("writes nothing more once the edits are discarded", async () => {
      const add = vi.spyOn(toastManager, "add");
      // The notice of a failed save outlives its test, and one shows per file.
      const file = { ...host, relativePath: "/etc/discarded" };
      const state = { disk: "base" };
      serve(state, () => answerLost);
      getUnsavedFile.mockReset().mockReturnValue(null);
      await using _screen = await render(<OutsideFile file={file} />, { router: false });
      using _timers = fakeTimers();
      draftBase.value = "base";
      changeFileSaveSession(file, "lost");
      await vi.runAllTimersAsync();
      // One notice shows per file, so the first has to leave before the conflict's appears.
      add.mock.lastCall![0].onRemove!();
      state.disk = "someone else's";
      changeFileSaveSession(file, "mine");
      await vi.runAllTimersAsync();
      const conflict = add.mock.calls.findLast(([toast]) => toast.actionProps !== undefined)![0];

      state.disk = "lost";
      let answer = (_result: unknown) => {};
      runAtomCommand.mockReset().mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            answer = resolve;
          }),
      );
      changeFileSaveSession(file, "mine, again");
      await vi.runAllTimersAsync();
      conflict.actionProps!.onClick!({} as never);
      answer(refused("changed_on_disk"));
      await vi.runAllTimersAsync();

      expect(runAtomCommand).toHaveBeenCalledOnce();
    });
  });
});
