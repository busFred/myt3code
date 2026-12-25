import {
  type DesktopBridge,
  type DesktopSaveWorkResult,
  EnvironmentId,
  ThreadId,
} from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { Atom } from "effect/reactivity";
import * as Option from "effect/Option";
import { useLayoutEffect, useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render, stubGlobal } from "../test/render";
import { Input } from "./components/ui/input";
import { Textarea } from "./components/ui/textarea";
import { COMPOSER_DRAFT_STORAGE_KEY, useComposerDraftStore } from "./composerDraftStore";
import { addAppWindow, removeAppWindow } from "./lib/appWindows";
import { saveWork, startSaveWork } from "./saveWork";
import { chooseRawAudio } from "./speech/voiceConsent";
import { useRetainedVoiceInputSession, type VoiceInputSession } from "./speech/voiceInputSession";
import { environmentPresentations } from "./state/presentation";
import { environmentShell } from "./state/shell";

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
  const [dictated, setDictated] = useState("");
  return (
    <>
      <Input aria-label="Commit message" defaultValue="feat: " />
      <Input aria-label="Find" type="search" />
      <Input aria-label="Address" data-passing-text />
      <Textarea aria-label="Comment" value={dictated} onChange={() => {}} />
      <button onClick={() => setDictated("spoken words")}>Dictate</button>
      <button onClick={() => setDictated("")}>Send</button>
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
  expect(await page.ask()).toBe("saved");

  // Taking a change back is no change.
  const message = screen.getByLabelText("Commit message");
  await userEvent.type(message, "x");
  expect(await page.ask()).toBe("unsaved");
  await userEvent.type(message, "{Backspace}");
  expect(await page.ask()).toBe("saved");

  // Dictation fills a field without any typing.
  await click("Dictate");
  expect(await page.ask()).toBe("unsaved");
  await click("Send");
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
  } finally {
    removeAppWindow(view);
    frame.remove();
  }
});

it.each([
  { name: "a running thread", phase: "connected", status: "running", answer: "working" },
  { name: "only finished threads", phase: "connected", status: "idle", answer: "saved" },
  { name: "no connection to ask", phase: "reconnecting", status: "idle", answer: "working" },
])("tells the app about a server that ends with it: $name", async ({ phase, status, answer }) => {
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
              entry: {
                target: { _tag: "BearerConnectionTarget", connectionId: "local:wsl:default" },
              },
              connection: { phase },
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
