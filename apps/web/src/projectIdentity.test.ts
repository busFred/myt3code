import { expect, it } from "vite-plus/test";

import { assignProjectColors, projectColorKey } from "./projectIdentity";

const project = (title: string, day = 1) => ({
  title,
  createdAt: `2026-01-${String(day).padStart(2, "0")}T00:00:00.000Z`,
});

it("gives 17 projects 17 colors, and each keeps its own when others come and go", () => {
  const projects = Array.from({ length: 17 }, (_, index) => project(`p${index}`, index + 1));
  const colors = assignProjectColors(projects, {});
  expect(new Set(Object.values(colors)).size).toBe(17);
  expect(Object.values(colors)).not.toContain("gray");
  expect(assignProjectColors(projects.slice(5), colors)).toBe(colors);

  // Both names alone give pink.
  const pair = assignProjectColors([project("myt3code"), project("t3-vscode", 2)], {});
  expect(pair["myt3code"]).toBe("pink");
  expect(pair["t3-vscode"]).not.toBe("pink");

  // With none free, one more takes the color of a project that is away.
  const more = assignProjectColors([...projects.slice(1), project("new", 20)], colors);
  expect(more["new"]).toBe(colors["p0"]);
  expect(more["p0"]).toBeUndefined();
  const shared = assignProjectColors([...projects, project("new", 20)], colors);
  expect(shared).toMatchObject(colors);
  expect(assignProjectColors([...projects, project("new", 20)], shared)).toBe(shared);
});

it("moves a project off a color the user gives to another one", () => {
  const colors = assignProjectColors([project("myt3code"), project("other", 2)], {});
  const next = assignProjectColors(
    [
      project("myt3code"),
      { ...project("other", 2), projectIcon: { kind: "monogram", text: "OT", color: "pink" } },
    ],
    colors,
  );
  expect(next[projectColorKey("Other")]).toBe("pink");
  expect(next["myt3code"]).not.toBe("pink");
});
