import {
  type DesktopBridge,
  type DesktopSaveWorkResult,
  EnvironmentId,
  IssueTrackerKind,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { Atom } from "effect/reactivity";
import * as Option from "effect/Option";
import { type ReactNode, useLayoutEffect, useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render, stubGlobal } from "../test/render";
import type { PastedKey } from "./components/chat/PastedSecretChips";
import { appendPendingKeys, usePendingKeys } from "./components/chat/pendingKeys";
import { IssueCommentComposer } from "./components/issue/IssueCommentComposer";
import { ReviewThreadCard } from "./components/pullRequest/PullRequestReviewAnnotation";
import { Combobox, ComboboxInput } from "./components/ui/combobox";
import { DraftInput } from "./components/ui/draft-input";
import { Input } from "./components/ui/input";
import { Textarea } from "./components/ui/textarea";
import { COMPOSER_DRAFT_STORAGE_KEY, useComposerDraftStore } from "./composerDraftStore";
import { addAppWindow, removeAppWindow } from "./lib/appWindows";
import { AppAtomRegistryProvider } from "./rpc/atomRegistry";
import { saveWork, startSaveWork } from "./saveWork";
import { chooseRawAudio } from "./speech/voiceConsent";
import { useRetainedVoiceInputSession, type VoiceInputSession } from "./speech/voiceInputSession";
import { environmentPresentations } from "./state/presentation";
import { environmentShell } from "./state/shell";
import { forgetTypedText } from "./typedText";

const thread = scopeThreadRef(EnvironmentId.make("environment-save"), ThreadId.make("thread-save"));
const type = (text: string) => useComposerDraftStore.getState().setPrompt(thread, text);
/** What a page that starts now would read back. */
const onDisk = () => localStorage.getItem(COMPOSER_DRAFT_STORAGE_KEY) ?? "";

/** The page as the desktop app starts it, and how that app asks it to save. */
function setup() {
  let ask: (() => Promise<DesktopSaveWorkResult>) | undefined;
  const stub = stubGlobal("desktopBridge", {
    getLocalEnvironmentBootstraps: () => [],
    onSaveWork: (listener) => {
      ask = listener;
      return () => {};
    },
  } as Partial<DesktopBridge>);
  startSaveWork();
  type("a draft that can be saved");
  return { ask: () => ask!(), [Symbol.dispose]: () => stub[Symbol.dispose]() };
}

it("keeps text typed right before and right after the desktop app asks to save", async () => {
  type("typed a moment ago");
  // Without the save it is not there yet: drafts are written 300 ms after the typing.
  expect(onDisk()).not.toContain("typed a moment ago");
  expect(await saveWork()).toBe("saved");
  expect(onDisk()).toContain("typed a moment ago");
  // The window stays a little longer, and someone types on.
  type("typed a moment ago, and a last word");
  await Promise.resolve();
  expect(onDisk()).toContain("typed a moment ago, and a last word");
});

it("says so when the drafts cannot be written", async () => {
  using _full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("full", "QuotaExceededError");
  });
  type("does not fit any more");
  expect(await saveWork()).toBe("failed");
});

it("leaves what only the user can save to the user", async () => {
  const hold = (event: Event) => event.preventDefault();
  window.addEventListener("beforeunload", hold);
  try {
    expect(await saveWork()).toBe("unsaved");
  } finally {
    window.removeEventListener("beforeunload", hold);
  }
});

it("does not cut off a voice recording", async () => {
  using page = setup();
  // The microphone question stays open, as while someone reads it.
  using _microphone = vi
    .spyOn(navigator.mediaDevices, "getUserMedia")
    .mockReturnValue(new Promise(() => {}));
  chooseRawAudio(true);
  const seen = vi.fn<(session: VoiceInputSession | null) => void>();
  function Editor() {
    const { session } = useRetainedVoiceInputSession({ prepared: null, grantId: null });
    useLayoutEffect(() => seen(session));
    return null;
  }
  try {
    await using _screen = await render(<Editor />);
    expect(await page.ask()).toBe("saved");
    const session = seen.mock.lastCall?.[0];
    void session!.start({
      ownerKey: "draft",
      label: null,
      persistent: false,
      open: null,
      attachRecording: async () => {},
      readDraft: () => ({ text: "", selection: { start: 0, end: 0 } }),
      commitDraft: () => {},
      readContext: () => {
        throw new Error("a raw recording asks for no context");
      },
    });
    await vi.waitFor(() => expect(session!.state.phase).not.toBe("idle"));
    expect(session!.state.phase).toBe("preparing");
    expect(await page.ask()).toBe("unsaved");
  } finally {
    chooseRawAudio(false);
  }
});

function Forms() {
  const [step, setStep] = useState(1);
  const [renaming, setRenaming] = useState(false);
  return (
    <>
      <Input aria-label="Commit message" defaultValue="feat: " />
      <Input aria-label="Find" type="search" />
      <Input aria-label="Address" data-passing-text />
      <Combobox items={["Blue", "Green"]}>
        <ComboboxInput aria-label="Color" />
      </Combobox>
      <Textarea aria-label="Instructions" defaultValue="saved long ago" />
      <button onClick={() => setRenaming(true)}>Rename</button>
      {renaming ? (
        <input
          aria-label="Title"
          onKeyDown={(event) => event.key === "Enter" && setRenaming(false)}
        />
      ) : null}
      {step > 0 ? (
        <div role="dialog" aria-label="Task">
          {step === 1 ? <Input aria-label="Task name" /> : null}
          <button onClick={() => setStep(2)}>Next</button>
          <button onClick={() => setStep(0)}>Done</button>
        </div>
      ) : null}
    </>
  );
}

it("does not lose text typed into any form", async () => {
  using page = setup();
  await using screen = await render(<Forms />);
  const click = (name: string) => userEvent.click(screen.getByRole("button", { name }));
  expect(await page.ask()).toBe("saved");

  // A step that is gone from the page still lives in its dialog.
  await userEvent.type(screen.getByLabelText("Task name"), "Nightly");
  expect(await page.ask()).toBe("unsaved");
  await click("Next");
  expect(await page.ask()).toBe("unsaved");
  await click("Done");
  expect(await page.ask()).toBe("saved");

  await click("Rename");
  await userEvent.type(screen.getByLabelText("Title"), "New title");
  expect(await page.ask()).toBe("unsaved");
  await userEvent.keyboard("{Enter}");
  expect(await page.ask()).toBe("saved");

  // Searching and addresses pass by.
  await userEvent.type(screen.getByLabelText("Find"), "word");
  await userEvent.type(screen.getByLabelText("Address"), "example.com");
  await userEvent.type(screen.getByRole("combobox", { name: "Color" }), "Gre");
  expect(await page.ask()).toBe("saved");

  // Taking a change back is no change.
  const message = screen.getByLabelText("Commit message");
  await userEvent.type(message, "x");
  expect(await page.ask()).toBe("unsaved");
  await userEvent.type(message, "{Backspace}");
  expect(await page.ask()).toBe("saved");
});

/** Fields that save by themselves or by a button, and a row that leaves its form once it is sent. */
function Settings() {
  const [saved, setSaved] = useState("old");
  const [endpoint, setEndpoint] = useState("");
  const [savedEndpoint, setSavedEndpoint] = useState("");
  const [sent, setSent] = useState(false);
  return (
    <>
      <DraftInput
        aria-label="Name"
        value={saved}
        aria-invalid={saved.includes("?")}
        onCommit={setSaved}
      />
      <div data-saves-by-button>
        <DraftInput aria-label="New name" value="" onCommit={() => {}} />
      </div>
      <Input
        aria-label="Endpoint"
        value={endpoint}
        data-text-saved={endpoint === savedEndpoint}
        onChange={(event) => setEndpoint(event.currentTarget.value)}
      />
      <button onClick={() => setSavedEndpoint(endpoint)}>Save</button>
      <form onSubmit={(event) => event.preventDefault()}>
        {sent ? null : (
          <input aria-label="Tag" onKeyDown={(event) => setSent(event.key === "Enter")} />
        )}
      </form>
    </>
  );
}

it("stops asking about text that is saved, although its field is still there", async () => {
  using page = setup();
  await using screen = await render(<Settings />);
  const name = screen.getByLabelText("Name", { exact: true });
  await userEvent.type(name, "er");
  expect(await page.ask()).toBe("unsaved");
  await userEvent.keyboard("{Enter}");
  expect(await page.ask()).toBe("saved");
  // Typing the first text again is a change of the saved one.
  await userEvent.type(name, "{Backspace}{Backspace}");
  expect(await page.ask()).toBe("unsaved");
  await userEvent.keyboard("{Tab}");
  expect(await page.ask()).toBe("saved");
  // One that turns the text down goes on showing it.
  await userEvent.type(name, "?{Enter}");
  expect(await page.ask()).toBe("unsaved");
  await userEvent.type(name, "{Backspace}{Enter}");
  expect(await page.ask()).toBe("saved");

  await userEvent.type(screen.getByLabelText("Endpoint"), "https://example.com");
  expect(await page.ask()).toBe("unsaved");
  await userEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(await page.ask()).toBe("saved");

  await userEvent.type(screen.getByLabelText("Tag"), "v1");
  expect(await page.ask()).toBe("unsaved");
  await userEvent.keyboard("{Enter}");
  expect(await page.ask()).toBe("saved");
});

const environmentId = EnvironmentId.make("environment-save");
const projectId = ProjectId.make("project");
const tracker = IssueTrackerKind.make("github");
it.each<{ name: string; ui: ReactNode; open?: string; clear: string }>([
  {
    name: "an issue comment",
    ui: (
      <IssueCommentComposer
        environmentId={environmentId}
        reference={{ projectId, tracker, host: "github.com", scope: "o/r", key: "7" }}
        issueUrl="https://github.com/o/r/issues/7"
        blocked={null}
        audiences={false}
      />
    ),
    clear: "{Control>}a{/Control}{Delete}",
  },
  {
    name: "a reply on a pull request",
    ui: (
      <ReviewThreadCard
        thread={{
          id: "thread",
          path: "a.ts",
          line: 3,
          side: "right",
          isResolved: false,
          isOutdated: false,
          comments: [],
        }}
        workspaceRoot="/workspace"
        canReply
        canResolve={false}
        canReact={false}
        environmentId={environmentId}
        reference={{ projectId, repository: "o/r", number: 1 }}
        completionScope={null}
        pending={false}
        onReply={async () => true}
        onLoadMore={async () => null}
        canEditComment={() => false}
        onEditComment={async () => false}
        onToggleResolved={() => {}}
        onReacted={() => {}}
      />
    ),
    open: "Reply",
    clear: "{Escape}",
  },
])("does not lose $name whose page was left", async ({ ui, open, clear }) => {
  using page = setup();
  const show = (shown: ReactNode) => <AppAtomRegistryProvider>{shown}</AppAtomRegistryProvider>;
  await using screen = await render(show(ui));
  expect(await page.ask()).toBe("saved");
  if (open !== undefined) await userEvent.click(screen.getByRole("button", { name: open }));
  await userEvent.type(screen.getByRole("textbox"), "Half a thought");
  await screen.rerender(show(null));
  expect(await page.ask()).toBe("unsaved");
  await screen.rerender(show(ui));
  await userEvent.click(screen.getByRole("textbox"));
  await userEvent.keyboard(clear);
  await vi.waitFor(async () => expect(await page.ask()).toBe("saved"));
});

it("does not lose a key pasted into the composer", async () => {
  using page = setup();
  function Keys() {
    const [keys, update] = usePendingKeys("draft", "owner");
    const key = { value: "secret", name: "API_KEY" } as Omit<PastedKey, "id">;
    return (
      <>
        <button onClick={() => update((current) => appendPendingKeys(current, [key]))}>
          Paste
        </button>
        <button onClick={() => update(() => [])}>Remove {keys.length}</button>
      </>
    );
  }
  await using screen = await render(<Keys />);
  await userEvent.click(screen.getByRole("button", { name: "Paste" }));
  expect(await page.ask()).toBe("unsaved");
  await userEvent.click(screen.getByRole("button", { name: "Remove 1" }));
  expect(await page.ask()).toBe("saved");
});

it("watches the other windows the page draws", async () => {
  using page = setup();
  const frame = document.body.appendChild(document.createElement("iframe"));
  const view = frame.contentWindow!;
  addAppWindow(view);
  try {
    const field = view.document.body.appendChild(view.document.createElement("input"));
    field.value = "";
    field.dispatchEvent(new InputEvent("beforeinput", { bubbles: true, composed: true }));
    field.value = "typed there";
    expect(await page.ask()).toBe("unsaved");
    forgetTypedText(view.document);
    expect(await page.ask()).toBe("saved");
  } finally {
    removeAppWindow(view);
    frame.remove();
  }
});

const inWsl = { _tag: "BearerConnectionTarget", connectionId: "local:wsl:default" };
const primary = { _tag: "PrimaryConnectionTarget" };
it.each([
  { name: "a running thread", target: inWsl, answer: "working" },
  { name: "only finished threads", target: inWsl, status: "idle", answer: "saved" },
  {
    name: "no connection",
    target: inWsl,
    phase: "reconnecting",
    status: "idle",
    answer: "working",
  },
  { name: "its own server", target: primary, managed: "desktop-managed", answer: "working" },
  { name: "the service, which goes on", target: primary, managed: "boot-service", answer: "saved" },
])("tells the app about a server that ends with it: $name", async (given) => {
  const { target, managed, phase = "connected", status = "running", answer } = given;
  using page = setup();
  const environmentId = EnvironmentId.make("wsl");
  using _presentations = vi
    .spyOn(environmentPresentations, "presentationsAtom", "get")
    .mockReturnValue(
      Atom.make(
        new Map([
          [
            environmentId,
            {
              entry: { target },
              connection: { phase },
              serverConfig: { environment: { capabilities: { serverSelfUpdate: managed } } },
            },
          ],
        ]),
      ) as never,
    );
  using _shell = vi
    .spyOn(environmentShell, "stateValueAtom")
    .mockReturnValue(Atom.make({ snapshot: Option.some({ threads: [{ status }] }) }) as never);
  expect(await page.ask()).toBe(answer);
});
