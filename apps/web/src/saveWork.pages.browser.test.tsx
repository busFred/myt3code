import { createMemoryHistory } from "@tanstack/react-router";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import {
  DEFAULT_CLIENT_SETTINGS,
  ServerSettings,
  ServerSettingsError,
  type ServerSettingsPatch,
} from "@t3tools/contracts/settings";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import {
  answerRpc,
  dispatchedCommands,
  dropConnection,
  ENVIRONMENT_ID,
  type FakeDriver,
  installFakeEnvironment,
  threadWithHistory,
} from "../test/fakeEnvironment";
import { render } from "../test/render";
import { AppRoot } from "./AppRoot";
// Loaded by its route on demand; its first transform would take most of a test's time.
import "./components/ChatView";
import { useComposerDraftStore } from "./composerDraftStore";
import * as primaryAuth from "./environments/primary/auth";
import { __setClientSettingsForTests } from "./hooks/useSettings";
import { getRouter } from "./router";
import { saveWork } from "./saveWork";
import { startTypedTextWatch } from "./typedText";

vi.mock("~/environments/primary/auth", { spy: true });
// The socket is the only fake layer.
vi.mock("../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

const SAVED = {
  addProjectBaseDirectory: "~/code",
  branchNamingMode: "custom",
  branchNameInstructions: "Start with the issue number",
  reviewGuideInstructions: "Show the interfaces first",
  sourceControlWritingStyle: { mode: "custom", customInstructions: "Short subjects" },
  threadTitleInstructions: "At most six words",
} as const;
const savedSettings = Schema.decodeSync(ServerSettings)(SAVED);

/** What the app reads back and sends to its machines after a restart. */
const isStored = (text: string) => Object.values(localStorage).some((item) => item.includes(text));

/** The whole app on a machine whose owner has saved texts of their own in its settings. */
async function openApp(
  path: string,
  serverAnswers: Effect.Effect<void, ServerSettingsError> = Effect.void,
) {
  localStorage.clear();
  await using stack = new AsyncDisposableStack();
  const threads = [threadWithHistory("save-first", 1), threadWithHistory("save-second", 1)];
  useComposerDraftStore.setState(useComposerDraftStore.getInitialState(), true);
  stack.use(
    installFakeEnvironment(threads, {
      acceptCommands: true,
      everywhereSettings: true,
      agentFiles: true,
      settings: SAVED,
    }),
  );
  stack.use(
    answerRpc(WS_METHODS.serverUpdateSettings, ({ patch }: { patch: ServerSettingsPatch }) =>
      Effect.as(serverAnswers, applyServerSettingsPatch(savedSettings, patch)),
    ),
  );
  stack.use(
    answerRpc(WS_METHODS.agentFilesSkills, () =>
      Effect.succeed({ repositories: [], ownSkills: [], ownLocations: [] }),
    ),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    speechPostProcessingPrompt: { mode: "custom", customInstructions: "Keep every word" },
  });
  stack.use(
    vi
      .spyOn(primaryAuth, "resolveInitialServerAuthGateState")
      .mockResolvedValue({ status: "authenticated" }),
  );
  stack.defer(startTypedTextWatch());
  await page.viewport(1400, 900);
  const router = getRouter(createMemoryHistory({ initialEntries: [path] }));
  await router.load();
  stack.use(await render(<AppRoot router={router} />, { router: false }));
  return {
    app: stack.move(),
    open: async (to: string, screen?: string) =>
      void (await router.navigate({ to, search: screen === undefined ? {} : { screen } } as never)),
  };
}

const chat = `/${ENVIRONMENT_ID}/save-second`;
const named = (name: string) => page.getByRole("textbox", { name });

it("is ready to restart after ordinary work in the chat and the session list", async () => {
  const { app } = await openApp(chat);
  await using _app = app;
  const composer = page.getByTestId("composer-editor");

  await userEvent.type(composer, "Fix the build");
  // A message that is not sent yet is a draft, which the app saves itself.
  await vi.waitFor(async () => expect(await saveWork()).toBe("saved"));
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands().map(({ type }) => type)).toContain("message.dispatch"),
  );
  expect(await saveWork()).toBe("saved");

  await userEvent.keyboard("{Control>}k{/Control}");
  await userEvent.type(page.getByRole("dialog").getByRole("combobox"), "settings");
  expect(await saveWork()).toBe("saved");
  await userEvent.keyboard("{Escape}{Escape}");

  await userEvent.type(page.getByRole("combobox", { name: "Search threads" }), "first");
  expect(await saveWork()).toBe("saved");
});

it("is ready to restart after settings were changed and lists searched", async () => {
  const { app, open } = await openApp(chat);
  await using _app = app;

  await open("/settings-window/git-projects");
  await userEvent.type(named("Add project base directory"), "/work{Enter}");
  expect(await saveWork()).toBe("saved");

  await open("/settings-window/git-worktrees");
  await expect.element(page.getByText("Start with the issue number")).toBeVisible();
  expect(await saveWork()).toBe("saved");
  await userEvent.type(named("Value").first(), ", then two words");
  await userEvent.keyboard("{Tab}");
  expect(await saveWork()).toBe("saved");

  await open("/settings-window/sessions-messages");
  await userEvent.type(page.getByRole("spinbutton").first(), "1");
  await userEvent.keyboard("{Tab}");
  expect(await saveWork()).toBe("saved");

  await userEvent.type(page.getByRole("searchbox", { name: "Search settings" }), "voice");
  expect(await saveWork()).toBe("saved");

  await open("/pull-requests");
  await userEvent.type(page.getByPlaceholder("Search pull requests, or label:bug"), "crash");
  expect(await saveWork()).toBe("saved");

  await open("/limits-window");
  expect(await saveWork()).toBe("saved");
});

const press = (key: string) => userEvent.keyboard(`{${key}}`);
const click = (name: string | RegExp) => page.getByRole("button", { name }).first().click();

it.each<{
  name: string;
  path: string;
  screen?: string;
  type: () => Promise<unknown>;
  /** For a field that saves when it is left, which can happen by itself, such as on a busy computer. */
  savesWhenLeft?: string;
  /** What leaves the text as unsaved as before. */
  meanwhile?: () => Promise<unknown>;
  finish: () => Promise<unknown>;
}>([
  {
    name: "a setting that is being typed",
    path: "/settings-window/git-projects",
    type: () => userEvent.type(named("Add project base directory"), "/work"),
    savesWhenLeft: "/work",
    finish: () => press("Enter"),
  },
  {
    name: "instructions that are being typed",
    path: "/settings-window/git-worktrees",
    type: () => userEvent.type(named("Value").first(), ", then two words"),
    savesWhenLeft: ", then two words",
    finish: () => press("Tab"),
  },
  {
    name: "instructions on a screen with a Save button",
    path: "/settings-window/sessions-new",
    screen: "titles",
    type: () => userEvent.type(page.getByRole("textbox"), ", start with the area"),
    meanwhile: () => press("Tab"),
    finish: () => click("Save"),
  },
  {
    name: "a new skill, whose fields save nothing yet",
    path: "/settings-window/agents-skills",
    screen: "create",
    type: () => userEvent.type(page.getByRole("textbox").first(), "release-notes"),
    meanwhile: () => press("Tab"),
    finish: () => click("Cancel"),
  },
  {
    name: "a task in a dialog",
    path: "/settings-window/agents-automations",
    type: async () => {
      await click(/New|Add/);
      await userEvent.type(page.getByPlaceholder("e.g. Check for Sentry issues"), "Nightly build");
    },
    meanwhile: () => press("Tab"),
    finish: () => click("Cancel"),
  },
])(
  "does not restart over $name",
  async ({ path, screen, type, savesWhenLeft, meanwhile, finish }) => {
    const { app, open } = await openApp(chat);
    await using _app = app;
    await open(path, screen);
    await type();
    // The field may have lost the focus by itself, and then it has saved.
    const isTyping = document.activeElement?.matches("input, textarea") === true;
    const answer = await saveWork();
    if (savesWhenLeft === undefined || isTyping) expect(answer).toBe("unsaved");
    else expect([answer, isStored(savesWhenLeft)]).toEqual(["saved", true]);
    if (meanwhile !== undefined) {
      await meanwhile();
      expect(await saveWork()).toBe("unsaved");
    }
    await finish();
    await vi.waitFor(async () => expect(await saveWork()).toBe("saved"));
  },
);

it.each<{ name: string; takeAway: (open: (to: string) => Promise<void>) => unknown }>([
  { name: "the focus", takeAway: () => (document.activeElement as HTMLElement).blur() },
  {
    name: "the focus right after the last key",
    takeAway: () => {
      document.execCommand("insertText", false, " now");
      (document.activeElement as HTMLElement).blur();
      expect(isStored(", then two words now")).toBe(true);
    },
  },
  { name: "the page", takeAway: (open) => open("/settings-window/git-projects") },
  { name: "the server", takeAway: () => dropConnection() },
])("keeps typed instructions that lose $name", async ({ takeAway }) => {
  const { app, open } = await openApp(chat);
  await using stack = new AsyncDisposableStack();
  stack.use(app);
  await open("/settings-window/git-worktrees");
  await userEvent.type(named("Value").first(), ", then two words");
  expect(await saveWork()).toBe("unsaved");
  expect(isStored(", then two words")).toBe(false);

  const back = (await takeAway(open)) as Disposable | undefined;
  if (back !== undefined) stack.defer(() => back[Symbol.dispose]());
  // Never "saved" before the text is where a restart finds it.
  await vi.waitFor(async () => {
    const answer = await saveWork();
    expect([answer === "unsaved", isStored(", then two words")]).toEqual([false, true]);
  });
});

it("does not restart while no disk or server has the text", async () => {
  const { app, open } = await openApp(chat);
  await using _app = app;
  await open("/settings-window/git-worktrees");
  await userEvent.type(named("Value").first(), ", then two words");
  {
    const setItem = Storage.prototype.setItem;
    using _full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
      this: Storage,
      key,
      value,
    ) {
      if (value.includes(", then two words")) throw new DOMException("full", "QuotaExceededError");
      setItem.call(this, key, value);
    });
    await press("Tab");
    expect(await saveWork()).toBe("failed");
  }
  expect(await saveWork()).toBe("saved");
  expect(isStored(", then two words")).toBe(true);
});

it.each([
  { server: "takes it", refusal: null, answer: "saved" },
  {
    server: "refuses it",
    refusal: new ServerSettingsError({ settingsPath: "settings.json", operation: "write-file" }),
    answer: "failed",
  },
])("waits for a setting only the server keeps, which $server", async ({ refusal, answer }) => {
  const reply = Promise.withResolvers<void>();
  const asked = vi.fn(() => reply.promise);
  const { app, open } = await openApp(
    chat,
    Effect.andThen(Effect.promise(asked), refusal === null ? Effect.void : Effect.fail(refusal)),
  );
  await using _app = app;
  await open("/settings-window/git-projects");
  await userEvent.type(named("Add project base directory"), "/work{Enter}");
  await vi.waitFor(() => expect(asked).toHaveBeenCalled());
  const said = vi.fn();
  const saying = saveWork().then(said);
  await expect.element(named("Add project base directory")).toBeVisible();
  expect(said).not.toHaveBeenCalled();
  reply.resolve();
  await saying;
  expect(said).toHaveBeenCalledWith(answer);
});
