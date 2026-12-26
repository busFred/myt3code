import { AuthFilesystemWriteScope, type AuthSessionState } from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProjectWriteFileError } from "@t3tools/contracts/project";
import { fileContentRevision } from "@t3tools/shared/fileContentRevision";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { StrictMode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { toastManager } from "~/components/ui/toast";
import { workSavers } from "~/workSavers";
import { render, fakeTimers } from "../../../test/render";
import {
  changeFileSaveSession,
  dropFileDraft,
  saveOverChangedFile,
  useFileSaveSession,
} from "./fileSaveSessions";
import { getUnsavedProjectFile, setProjectFileQueryData } from "./projectFilesQueryState";

const { runAtomCommand, sessionState, disk } = vi.hoisted(() => ({
  runAtomCommand: vi.fn(),
  sessionState: { atom: null as unknown },
  disk: { text: "read" },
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
// The same goes for a real file read, so this one answers at once.
vi.mock(import("~/state/projects"), async (original) => {
  const actual = await original();
  const { AsyncResult: Result, Atom } = await import("effect/reactivity");
  return {
    ...actual,
    projectEnvironment: {
      ...actual.projectEnvironment,
      readFile: Atom.family(() =>
        Atom.make(() => Result.success({ contents: disk.text, truncated: false })),
      ) as never,
    },
  };
});

const target = {
  environmentId: EnvironmentId.make("file-save-sessions-browser"),
  cwd: "/workspace",
  relativePath: "README.md",
};
const onPendingChange = vi.fn();

/** What an editor showing `shown` does when the person's typing makes it `contents`. */
function typeIn(file: typeof target, contents: string, shown: string) {
  setProjectFileQueryData(file.environmentId, file.cwd, file.relativePath, contents, shown);
  changeFileSaveSession(file, contents);
}
const edit = (contents: string, shown: string) => typeIn(target, contents, shown);
const draft = () => getUnsavedProjectFile(target.environmentId, target.cwd, target.relativePath);
const asksBeforeLeaving = () =>
  !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));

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
    await using screen = await render(
      <StrictMode>
        <EditorSurface />
      </StrictMode>,
      { router: false }, // no routes involved; the surfaces are bare effect hosts
    );
    using _timers = fakeTimers();
    edit("draft", "read");

    await screen.rerender(
      <StrictMode>
        <MarkdownSurface />
      </StrictMode>,
    );
    finishWrite();
    await vi.runAllTimersAsync();

    expect(runAtomCommand.mock.calls.map(([, , request]) => request)).toEqual([
      {
        environmentId: target.environmentId,
        input: {
          cwd: "/workspace",
          relativePath: "README.md",
          contents: "draft",
          ifRevisions: [fileContentRevision("read")],
        },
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
    await using _screen = await render(<EditorSurface />, { router: false });
    using _timers = fakeTimers();

    // The socket is down, but the last session state still grants write access.
    appAtomRegistry.set(sessionAtom, AsyncResult.waiting(AsyncResult.success(session)));
    edit("- jam", "");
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
      await using _screen = await render(<OutsideFile />, { router: false });
      using _timers = fakeTimers();
      typeIn(host, "first", "base");
      await vi.runAllTimersAsync();
      expect(state.disk).toBe("first");
      typeIn(host, "first and second", "first");
      await vi.runAllTimersAsync();

      expect(state.disk).toBe("first and second");
      expect(onPendingChange).toHaveBeenLastCalledWith("/etc/hosts", false);
    });

    it("keeps a version that only matches a save the server refused", async () => {
      const state = { disk: "base" };
      serve(state, () => refused("operation_failed"));
      await using _screen = await render(<OutsideFile />, { router: false });
      using _timers = fakeTimers();
      typeIn(host, "same text", "base");
      await vi.runAllTimersAsync();
      // Another program writes that text itself, and the file can be written again.
      state.disk = "same text";
      serve(state, (contents) => {
        state.disk = contents;
        return AsyncResult.success(undefined);
      });
      typeIn(host, "mine", "same text");
      await vi.runAllTimersAsync();

      expect(state.disk).toBe("same text");
      dropFileDraft(host);
    });

    it("writes nothing more once the edits are discarded", async () => {
      const add = vi.spyOn(toastManager, "add");
      // The notice of a failed save outlives its test, and one shows per file.
      const file = { ...host, relativePath: "/etc/discarded" };
      const state = { disk: "base" };
      serve(state, () => answerLost);
      await using _screen = await render(<OutsideFile file={file} />, { router: false });
      using _timers = fakeTimers();
      typeIn(file, "lost", "base");
      await vi.runAllTimersAsync();
      // One notice shows per file, so the first has to leave before the conflict's appears.
      add.mock.lastCall![0].onRemove!();
      state.disk = "someone else's";
      typeIn(file, "mine", "lost");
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
      typeIn(file, "mine, again", "mine");
      await vi.runAllTimersAsync();
      conflict.actionProps!.onClick!({} as never);
      answer(refused("changed_on_disk"));
      await vi.runAllTimersAsync();

      expect(runAtomCommand).toHaveBeenCalledOnce();
    });
  });

  it("saves and asks before the page closes only while typed text is not on disk", async () => {
    runAtomCommand
      .mockReset()
      .mockResolvedValue(AsyncResult.failure(Cause.fail("permission denied")));
    await using _screen = await render(<EditorSurface />, { router: false });
    using _timers = fakeTimers();
    expect(asksBeforeLeaving()).toBe(false);

    edit("read, mine", "read");
    expect(asksBeforeLeaving()).toBe(true);
    expect(runAtomCommand).toHaveBeenCalledOnce();
    await vi.runAllTimersAsync();
    expect(asksBeforeLeaving()).toBe(true);
    await vi.runAllTimersAsync();

    // Taken back to the text on disk.
    edit("read", "read, mine");
    expect(asksBeforeLeaving()).toBe(false);
    await vi.runAllTimersAsync();

    // Taken back while the save of the edit runs, which can still reach the file.
    const save = Promise.withResolvers<unknown>();
    runAtomCommand.mockReturnValueOnce(save.promise);
    edit("read, mine", "read");
    expect(asksBeforeLeaving()).toBe(true);
    edit("read", "read, mine");
    expect(asksBeforeLeaving()).toBe(true);
    save.resolve(AsyncResult.failure(Cause.fail("permission denied")));
    await vi.runAllTimersAsync();
    expect(asksBeforeLeaving()).toBe(false);
    await vi.runAllTimersAsync();

    runAtomCommand.mockResolvedValue(AsyncResult.success(undefined));
    edit("read, mine again", "read");
    await vi.runAllTimersAsync();
    expect(asksBeforeLeaving()).toBe(false);
  });

  it("tells the desktop app that a closed file still has text to decide on", async () => {
    disk.text = "read";
    const failure = "changed_on_disk";
    const refused = new ProjectWriteFileError({ cwd: "/", relativePath: "f", failure });
    runAtomCommand.mockReset().mockResolvedValue(AsyncResult.failure(Cause.fail(refused)));
    const saveAll = async () =>
      (await Promise.all(Array.from(workSavers, (save) => save()))).every(Boolean);
    {
      await using _screen = await render(<EditorSurface />, { router: false });
      using _timers = fakeTimers();
      edit("read, mine", "read");
      await vi.runAllTimersAsync();
    }
    expect(draft()?.changedOnDisk).toBe(true);
    expect(await saveAll()).toBe(false);
    dropFileDraft(target);
    expect(await saveAll()).toBe(true);
  });

  it("never writes over a change from outside until the person chooses", async () => {
    disk.text = "read";
    runAtomCommand.mockReset().mockImplementation(async (_registry, _command, { input }) => {
      if (input.ifRevisions && !input.ifRevisions.includes(fileContentRevision(disk.text))) {
        const failure = "changed_on_disk";
        return AsyncResult.failure(
          Cause.fail(new ProjectWriteFileError({ cwd: "/", relativePath: "f", failure })),
        );
      }
      disk.text = input.contents;
      return AsyncResult.success(undefined);
    });
    await using _screen = await render(<EditorSurface />, { router: false });
    using _timers = fakeTimers();
    edit("read, mine", "read");
    await vi.runAllTimersAsync();
    expect(disk.text).toBe("read, mine");

    disk.text = "from an agent";
    edit("read, mine, more", "read, mine");
    await vi.runAllTimersAsync();
    edit("read, mine, more, still", "read, mine, more");
    await vi.runAllTimersAsync();
    expect(disk.text).toBe("from an agent");
    expect(draft()?.data.contents).toBe("read, mine, more, still");

    // The decision covers one save. If that one fails, the next must not remove a later change.
    runAtomCommand.mockResolvedValueOnce(AsyncResult.failure(Cause.fail("host is not connected")));
    saveOverChangedFile(target, onPendingChange);
    await vi.runAllTimersAsync();
    disk.text = "from an agent, later";
    edit("mine, still", "read, mine, more, still");
    await vi.runAllTimersAsync();
    expect(disk.text).toBe("from an agent, later");

    // It writes at once, and the question stays until the answer.
    saveOverChangedFile(target, onPendingChange);
    expect(disk.text).toBe("mine, still");
    expect(draft()?.changedOnDisk).toBe(true);
    await vi.runAllTimersAsync();
    expect(draft()).toBeNull();

    disk.text = "from an agent again";
    edit("mine again", "mine, still");
    await vi.runAllTimersAsync();
    dropFileDraft(target);
    await vi.runAllTimersAsync();
    expect(disk.text).toBe("from an agent again");
    expect(draft()).toBeNull();

    // A save can arrive while its answer is lost. The next one is not a conflict with itself.
    runAtomCommand.mockImplementationOnce(async (_registry, _command, { input }) => {
      disk.text = input.contents;
      return AsyncResult.failure(Cause.interrupt());
    });
    edit("arrived", "from an agent again");
    await vi.runAllTimersAsync();
    edit("arrived, more", "arrived");
    await vi.runAllTimersAsync();
    expect(disk.text).toBe("arrived, more");
  });
});
