import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";
import { userEvent, page } from "vite-plus/test/browser";
import { FileDiffIcon, PlayIcon } from "lucide-react";
import appCss from "~/index.css?inline";
import { render } from "../../../test/render";
import { ChatHeader } from "./ChatHeader";
import { FileSurfaceAction } from "../files/fileSurfaceChrome";
import { ChatHeaderActions } from "./ChatHeaderActions";
import { OpenInPicker } from "./OpenInPicker";

const persisted = vi.hoisted(() => ({ title: "" }));
const openMenu = vi.hoisted(() => vi.fn());
vi.mock(import("../../state/session"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentScope: () => true,
  readEnvironmentScope: () => true,
}));
vi.mock(import("../../state/use-orchestration-command"), async (importOriginal) => ({
  ...(await importOriginal()),
  useOrchestrationCommand: (() =>
    async ({ input }: { input: { title: string } }) => {
      persisted.title = input.title;
      return { _tag: "Success" };
    }) as never,
}));
vi.mock(import("~/hooks/useThreadActionMenu"), () => ({
  useThreadActionMenu: ((input: {
    threadRef: { threadId: string } | null;
    onStartRename: () => void;
  }) => ({
    openMenu: () => openMenu(input.threadRef?.threadId),
    closeMenu: () => {},
    readMenu: () => ({
      items: [
        { id: "find", label: "Find in thread", detail: "Ctrl+F" },
        { id: "rename", label: "Rename…", separatorBefore: true },
      ],
      run: async (id: string) => {
        if (id === "rename") input.onStartRename();
      },
    }),
  })) as never,
}));

function header(title: string) {
  return (
    <>
      <ChatHeader
        activeThreadEnvironmentId={EnvironmentId.make("environment")}
        activeThreadId={ThreadId.make("thread")}
        activeThreadTitle={title}
        isServerThread
        activeProject={null}
        originTitle={null}
        originDescription={null}
        onOpenOrigin={() => {}}
        rightPanelOpen={false}
        onNewThreadInProject={() => {}}
      />
      <div tabIndex={0}>Outside rename</div>
    </>
  );
}

it.each(["blur", "Enter"] as const)(
  "preserves a concurrent title update when an untouched rename ends with %s",
  async (finish) => {
    persisted.title = "New thread";
    await using screen = await render(header(persisted.title));
    await screen.getByRole("button", { name: "Thread actions for New thread" }).dblClick();
    const input = screen.getByRole("textbox", { name: "Thread title" });
    await expect.element(input).toHaveValue("New thread");

    persisted.title = "Fix login redirect";
    await screen.rerender(header(persisted.title));
    openMenu.mockClear();
    const outside = screen.getByText("Outside rename");
    if (finish === "Enter") await userEvent.keyboard("{Enter}");
    else await outside.click();

    await expect.element(input).not.toBeInTheDocument();
    await expect
      .element(
        finish === "Enter"
          ? screen.getByRole("button", { name: "Thread actions for Fix login redirect" })
          : outside,
      )
      .toHaveFocus();
    expect(openMenu).not.toHaveBeenCalled();
    expect(persisted.title).toBe("Fix login redirect");

    await screen.rerender(header(persisted.title));
    await screen.getByRole("button", { name: "Thread actions for Fix login redirect" }).dblClick();
    await screen.getByRole("textbox", { name: "Thread title" }).fill("My edited title");
    persisted.title = "Another concurrent title";
    await screen.rerender(header(persisted.title));
    await userEvent.keyboard("{Enter}");
    await expect
      .element(screen.getByRole("textbox", { name: "Thread title" }))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: "Thread actions for Another concurrent title" }))
      .toHaveFocus();
    expect(persisted.title).toBe("My edited title");
  },
);

it("keeps the title readable in a narrow group and everything else in one menu", async () => {
  const title = "Fix the updater so it compares versions as numbers";
  const environmentId = EnvironmentId.make("environment");
  const openChanges = vi.fn();
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  using _style = { [Symbol.dispose]: () => style.remove() };
  const at = (width: number) => (
    <div className="flex h-9 px-3" style={{ width }}>
      <ChatHeader
        activeThreadEnvironmentId={environmentId}
        activeThreadId={ThreadId.make("thread")}
        activeThreadTitle={title}
        isServerThread
        activeProject={null}
        originTitle="Release the next version"
        originDescription="Open parent thread: Release the next version"
        originThreadEnvironmentId={environmentId}
        originThreadId={ThreadId.make("parent")}
        onOpenOrigin={() => {}}
        rightPanelOpen={false}
        reserveControlSpace={false}
        trailing={
          <ChatHeaderActions
            environmentId={environmentId}
            sharedThreadRef={{ environmentId, threadId: ThreadId.make("thread") }}
            linkedItems={null}
            linkedItemsRef={null}
            changes={
              <FileSurfaceAction label="Changes" onPress={openChanges}>
                <FileDiffIcon />
              </FileSurfaceAction>
            }
            scripts={
              <FileSurfaceAction label="Run tests" onPress={() => {}}>
                <PlayIcon />
              </FileSurfaceAction>
            }
            openIn={
              <OpenInPicker
                compact
                displayMode="header"
                environmentId={environmentId}
                openFavoriteEditorShortcutLabel="Ctrl+O"
                availableEditors={["vscode", "file-manager"]}
                openInCwd="/workspace"
              />
            }
          />
        }
      />
    </div>
  );
  await using screen = await render(at(900));
  const actions = ["Changes", "Run tests"];
  for (const name of actions) {
    await expect.element(screen.getByRole("button", { name })).toBeVisible();
  }
  const more = screen.getByRole("button", { name: "More actions" });
  await expect
    .element(screen.getByRole("button", { name: "Open in VS Code" }))
    .not.toBeInTheDocument();
  const rowsOf = () =>
    page
      .getByRole("menuitem")
      .elements()
      .map((row) => row.textContent);
  await more.click();
  const always = ["Open in VS CodeCtrl+O", "Open in…", "Find in threadCtrl+F", "Rename…"];
  await vi.waitFor(() => expect(rowsOf()).toEqual(always));
  await page.getByRole("menuitem", { name: "Rename…" }).click();
  // The menu gives its focus back to its button first, which would have ended the rename.
  await expect.element(page.getByRole("menuitem").first()).not.toBeInTheDocument();
  await expect.element(screen.getByRole("textbox", { name: "Thread title" })).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  // The pointer would otherwise rest where the narrow menu opens, and highlight a row there.
  await screen.getByRole("heading", { name: title }).hover();

  await screen.rerender(at(280));
  const row = screen.container.querySelector("[data-toolbar-overflow]")!.parentElement!;
  // The menu button was there before, and the row takes its new width a frame later.
  await vi.waitFor(() => expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth));
  await expect.element(more).toBeVisible();
  expect(
    screen.getByRole("heading", { name: title }).element().getBoundingClientRect().width,
  ).toBeGreaterThan(84);
  for (const name of actions) {
    await expect.element(screen.getByRole("button", { name })).not.toBeInTheDocument();
  }
  (more.element() as HTMLElement).focus();
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(rowsOf()).toEqual([...actions, ...always]));
  await expect.element(page.getByRole("menuitem", { name: "Changes" })).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  expect(openChanges).toHaveBeenCalledOnce();

  await screen.rerender(at(900));
  await expect.element(screen.getByRole("button", { name: "Changes" })).toBeVisible();
});

it("does not open the current thread's menu when the parent is right-clicked", async () => {
  openMenu.mockClear();
  await using screen = await render(
    <ChatHeader
      activeThreadEnvironmentId={EnvironmentId.make("environment")}
      activeThreadId={ThreadId.make("thread")}
      activeThreadTitle="Child thread"
      isServerThread
      activeProject={null}
      originTitle="Parent thread"
      originDescription="Open parent thread: Parent thread"
      onOpenOrigin={() => {}}
      originThreadEnvironmentId={EnvironmentId.make("environment")}
      originThreadId={ThreadId.make("parent")}
      rightPanelOpen={false}
    />,
  );
  await screen
    .getByRole("button", { name: "Open parent thread: Parent thread" })
    .click({ button: "right" });
  expect(openMenu).not.toHaveBeenCalledWith("thread");
  expect(openMenu).toHaveBeenLastCalledWith("parent");

  await screen
    .getByRole("button", { name: "Thread actions for Child thread" })
    .click({ button: "right" });
  expect(openMenu).toHaveBeenLastCalledWith("thread");
});
