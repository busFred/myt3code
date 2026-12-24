import { expect, it } from "vite-plus/test";

import { isDirty, reloaded, settled } from "./agentFilesTree.logic";

const onDisk = (contents: string, exists = true) => ({
  contents,
  exists,
  editable: true,
  truncated: false,
});

it("never drops the user's text for a change on disk", () => {
  const opened = reloaded(undefined, onDisk("one"));
  expect(reloaded(opened, onDisk("two")).text).toBe("two");

  const edited = { ...opened, text: "mine" };
  const changed = reloaded(edited, onDisk("two"));
  expect(changed).toMatchObject({ text: "mine", saved: "one", changedTo: "two" });
  expect(settled(changed, "mine")).toMatchObject({ text: "mine", saved: "two" });
  expect(settled(changed, "disk")).toMatchObject({ text: "two", saved: "two" });

  // A file deleted meanwhile is created again, not saved over.
  const deleted = settled(reloaded(edited, onDisk("", false)), "mine");
  expect(deleted).toMatchObject({ text: "mine", saved: null });
  expect(isDirty(deleted)).toBe(true);
});
