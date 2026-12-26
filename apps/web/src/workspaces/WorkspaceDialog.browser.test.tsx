import { useState } from "react";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { RegistryContext } from "@effect/atom-react";

import { render } from "../../test/render";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { createWorkspace, editWorkspace, readWorkspace, useWorkspace } from "./data";
import { holdsNoProject, NO_PROJECT_ENTRY } from "./members";
import type { WorkspaceId } from "./types";
import { WorkspaceDialog } from "./WorkspaceDialog";

function Editing({ id }: { id: WorkspaceId }) {
  const workspace = useWorkspace(id);
  // Some places hand over the workspace as it was when Edit was clicked.
  const [opened] = useState(() => readWorkspace(id));
  return (
    <>
      <WorkspaceDialog workspace={opened} onClose={() => {}} />
      <output>{JSON.stringify([workspace?.name, workspace && holdsNoProject(workspace)])}</output>
    </>
  );
}

it("saves only what was changed in it, over what another machine changed meanwhile", async () => {
  const id = createWorkspace({ name: "Mine", projects: [], threads: ["machine:thread"] });
  await using _screen = await render(
    <RegistryContext value={appAtomRegistry}>
      <Editing id={id} />
    </RegistryContext>,
  );
  await expect.element(page.getByRole("textbox", { name: "Name" })).toHaveValue("Mine");

  editWorkspace(id, { kind: "addProject", project: NO_PROJECT_ENTRY });
  await expect.element(page.getByRole("checkbox", { name: /^No project/ })).toBeChecked();
  await page.getByRole("textbox", { name: "Name" }).fill("Ours");
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => document.querySelector("output")?.textContent).toBe('["Ours",true]');
});
