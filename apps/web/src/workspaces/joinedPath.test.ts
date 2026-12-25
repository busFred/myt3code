import { expect, it } from "vite-plus/test";

import { joinedPath } from "./joinedPath";

it.each([
  ["/home/user/notes", "docs/a.md", "/home/user/notes/docs/a.md"],
  ["C:\\Users\\user\\notes", "docs/a.md", "C:\\Users\\user\\notes\\docs\\a.md"],
  ["C:\\", "docs/a.md", "C:\\docs\\a.md"],
])("writes a path below %s as that machine does", (folder, path, expected) => {
  expect(joinedPath(folder, path)).toBe(expected);
});
