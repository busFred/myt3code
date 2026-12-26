import { expect, it } from "vite-plus/test";

import { workspaceNameField } from "./workspaceName.logic";

it("leaves a cleared name empty, and saves it under the suggestion", () => {
  expect(workspaceNameField(null, "app + site")).toMatchObject({ value: "app + site" });
  expect(workspaceNameField("", "app + site")).toEqual({
    value: "",
    placeholder: "app + site",
    saved: "app + site",
  });
  expect(workspaceNameField("Mine", "app + site")).toMatchObject({ value: "Mine", saved: "Mine" });
});
