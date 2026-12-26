import { createMemoryHistory } from "@tanstack/react-router";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import {
  answerRpc,
  dispatchedCommands,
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

/** The whole app on a machine whose owner has saved texts of their own in its settings. */
async function openApp(path: string) {
  await using stack = new AsyncDisposableStack();
  const threads = [threadWithHistory("save-first", 1), threadWithHistory("save-second", 1)];
  useComposerDraftStore.setState(useComposerDraftStore.getInitialState(), true);
  stack.use(
    installFakeEnvironment(threads, {
      acceptCommands: true,
      everywhereSettings: true,
      agentFiles: true,
      settings: {
        addProjectBaseDirectory: "~/code",
        branchNamingMode: "custom",
        branchNameInstructions: "Start with the issue number",
        reviewGuideInstructions: "Show the interfaces first",
        sourceControlWritingStyle: { mode: "custom", customInstructions: "Short subjects" },
        threadTitleInstructions: "At most six words",
      },
    }),
  );
  stack.use(answerRpc(WS_METHODS.serverUpdateSettings, () => Effect.never));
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

it("is ready to restart after a day of ordinary work", async () => {
  const { app, open } = await openApp(chat);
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
  /** What leaves the text as unsaved as before. */
  meanwhile?: () => Promise<unknown>;
  finish: () => Promise<unknown>;
}>([
  {
    name: "a setting that is being typed",
    path: "/settings-window/git-projects",
    type: () => userEvent.type(named("Add project base directory"), "/work"),
    finish: () => press("Enter"),
  },
  {
    name: "instructions that are being typed",
    path: "/settings-window/git-worktrees",
    type: () => userEvent.type(named("Value").first(), ", then two words"),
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
])("does not restart over $name", async ({ path, screen, type, meanwhile, finish }) => {
  const { app, open } = await openApp(chat);
  await using _app = app;
  await open(path, screen);
  await type();
  expect(await saveWork()).toBe("unsaved");
  if (meanwhile !== undefined) {
    await meanwhile();
    expect(await saveWork()).toBe("unsaved");
  }
  await finish();
  await vi.waitFor(async () => expect(await saveWork()).toBe("saved"));
});
