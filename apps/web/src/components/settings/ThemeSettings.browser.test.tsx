import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { setTheme, useTheme } from "../../hooks/useTheme";
import { getThemeColorVariable, type ThemeColorRole } from "../../themePalette";
import { ThemeLibrary } from "./ThemeSettings";

function Themes() {
  const theme = useTheme();
  return (
    <ThemeLibrary
      {...theme}
      customThemes={[]}
      initialAppearance={theme.resolvedTheme}
      isImportOpen={false}
      onImportOpenChange={() => {}}
    />
  );
}

it("offers and applies both VS Code Modern variants", async () => {
  setTheme("system");
  using _theme = { [Symbol.dispose]: () => setTheme("system") };
  await using screen = await render(<Themes />);
  const root = document.documentElement;
  const color = (role: ThemeColorRole) => root.style.getPropertyValue(getThemeColorVariable(role));

  await screen.getByRole("button", { name: "Use VS Code Modern theme" }).click();
  await screen.getByRole("button", { name: "Use dark mode", exact: true }).click();
  await expect
    .element(screen.getByRole("button", { name: "Use VS Code Modern dark mode" }))
    .toHaveAttribute("aria-pressed", "true");
  expect(root.dataset.themeId).toBe("vscode-modern");
  expect([
    color("canvas"),
    color("chrome"),
    color("sidebar"),
    color("border"),
    color("accent"),
  ]).toEqual(["#1f1f1f", "#181818", "#181818", "#2b2b2b", "#0078d4"]);

  await screen.getByRole("button", { name: "Use light mode", exact: true }).click();
  await expect
    .element(screen.getByRole("button", { name: "Use VS Code Modern light mode" }))
    .toHaveAttribute("aria-pressed", "true");
  expect(root.dataset.themeId).toBe("vscode-modern");
  expect([color("canvas"), color("chrome"), color("sidebar"), color("border")]).toEqual([
    "#ffffff",
    "#f8f8f8",
    "#f8f8f8",
    "#e5e5e5",
  ]);
});
