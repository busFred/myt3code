import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { parseVsCodeThemeFile } from "@t3tools/shared/vscodeThemeImport";
import { render } from "../../../test/render";
import {
  CUSTOM_THEMES_STORAGE_KEY,
  getCustomThemes,
  installCustomTheme,
  invalidateCustomThemes,
  themeColorToHex,
  parseThemeFile,
  THEME_FILE_VERSION,
} from "../../themePalette";
import { ThemeImportDialog } from "./ThemeImportDialog";
import {
  applySharedTheme,
  getThemeSnapshot,
  readSharedTheme,
  setAppearanceMode,
  setTheme,
} from "../../hooks/useTheme";

const searchOpenVsxThemes = vi.hoisted(() => vi.fn());

vi.mock("../chat/GlobalVoiceInputIndicator", () => ({ GlobalVoiceInputIndicator: () => null }));
vi.mock("../../hooks/useEnvironmentTheme", () => ({ useEnvironmentThemeDefinitions: () => [] }));
vi.mock("@t3tools/shared/openVsxThemes", () => ({
  searchOpenVsxThemes,
  importOpenVsxThemeExtension: vi.fn(),
}));

function isolateThemes() {
  const previous = localStorage.getItem(CUSTOM_THEMES_STORAGE_KEY);
  localStorage.removeItem(CUSTOM_THEMES_STORAGE_KEY);
  invalidateCustomThemes();
  return {
    [Symbol.dispose]() {
      if (previous === null) localStorage.removeItem(CUSTOM_THEMES_STORAGE_KEY);
      else localStorage.setItem(CUSTOM_THEMES_STORAGE_KEY, previous);
      invalidateCustomThemes();
    },
  };
}

function themeJsonc(name: string, background: string) {
  return `{
    // Tuned for 16" MacBook display
    "$schema": "https://example.com/color-theme.json",
    /* "night" variant */
    "name": "${name}",
    "colors": {
      "editor.background": "${background}",
    },
    "tokenColors": [],
  }`;
}

describe("ThemeImportDialog JSONC imports", () => {
  it.each(["paste", "file"])("imports a VS Code JSONC theme from %s", async (source) => {
    using _themes = isolateThemes();
    await using _screen = await render(
      <ThemeImportDialog
        open
        onOpenChange={() => {}}
        onImported={() => true}
        onImportedMany={() => {}}
      />,
    );
    const json = themeJsonc("JSONC Night", "#002b36");
    if (source === "paste") {
      await page.getByRole("textbox", { name: "Theme JSON" }).fill(json);
    } else {
      const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
      await userEvent.upload(input, new File([json], "night.json", { type: "application/json" }));
      await expect.element(page.getByRole("textbox", { name: "Theme JSON" })).toHaveValue(json);
    }
    expect(
      Array.from(document.querySelectorAll("pre code span"), (token) => token.textContent),
    ).toEqual([
      '"$schema"',
      '"https://example.com/color-theme.json"',
      '"name"',
      '"JSONC Night"',
      '"colors"',
      '"editor.background"',
      '"#002b36"',
      '"tokenColors"',
    ]);
    await page.getByRole("button", { name: "Add theme", exact: true }).click();

    expect(getCustomThemes().map((theme) => theme.label)).toEqual(["JSONC Night"]);
    expect(themeColorToHex(getCustomThemes()[0]!.colors.canvas)).toBe("#002b36");
  });
});

it("keeps a theme's tab colors when a version without them shares it back", () => {
  using _themes = isolateThemes();
  const previous = getThemeSnapshot();
  try {
    const { workbench, ...theme } = {
      version: THEME_FILE_VERSION,
      id: "shared-theme",
      name: "Shared theme",
      appearance: "dark",
      colors: { canvas: "#111111" },
      workbench: { dark: { tabsBackground: "#222222" } },
    };
    installCustomTheme(parseThemeFile({ ...theme, workbench }));
    expect(setTheme(theme.id)).toBe(true);
    const shared = readSharedTheme();
    applySharedTheme({ ...shared, customThemes: [theme] });
    expect(getCustomThemes()[0]?.workbench).toEqual(workbench);
    applySharedTheme({ ...shared, customThemes: [{ ...theme, workbench: {} }] });
    expect(getCustomThemes()[0]).not.toHaveProperty("workbench");
    expect(readSharedTheme().customThemes[0]).toHaveProperty("workbench", {});
  } finally {
    setTheme(previous.theme, previous.themeHalves ?? undefined);
  }
});

it("omits CSS in both directions and repaints an active theme after sharing", () => {
  using _themes = isolateThemes();
  const previous = getThemeSnapshot();
  const theme = {
    version: THEME_FILE_VERSION,
    id: "shared-theme",
    name: "Shared theme",
    appearance: "dark",
    colors: { canvas: "#111111" },
    css: ":root { --shared-theme-test: local; }",
  };
  const readCanvas = () =>
    themeColorToHex(document.documentElement.style.getPropertyValue("--app-theme-canvas"));
  try {
    installCustomTheme(parseThemeFile(theme));
    expect(setAppearanceMode("dark")).toBe(true);
    expect(setTheme(theme.id)).toBe(true);
    expect(readCanvas()).toBe("#111111");
    const shared = readSharedTheme();
    expect(shared.customThemes[0]).not.toHaveProperty("css");
    expect(
      applySharedTheme({
        ...shared,
        customThemes: [{ ...theme, colors: { canvas: "#222222" } }],
      }),
    ).toBe(true);
    expect(getCustomThemes()[0]).not.toHaveProperty("css");
    expect(readCanvas()).toBe("#222222");
  } finally {
    setTheme(previous.theme, previous.themeHalves ?? undefined);
    setAppearanceMode(previous.appearanceMode);
  }
});

function themeFile(fileName: string, name: string, type: "light" | "dark", background: string) {
  return new File(
    [JSON.stringify({ name, type, colors: { "editor.background": background }, tokenColors: [] })],
    fileName,
    { type: "application/json" },
  );
}

const githubBatch = [
  themeFile("github-dark.json", "GitHub Dark", "dark", "#0d1117"),
  themeFile("github-light.json", "GitHub Light", "light", "#ffffff"),
  themeFile("github.json", "GitHub", "dark", "#111827"),
];

describe("ThemeImportDialog batch imports", () => {
  it.each([false, true])(
    "numbers a paired theme that collides within the batch (installed: %s)",
    async (alreadyInstalled) => {
      using _themes = isolateThemes();
      if (alreadyInstalled) {
        installCustomTheme(
          parseVsCodeThemeFile({ name: "GitHub", colors: { "editor.background": "#222222" } }),
        );
      }
      const onOpenChange = vi.fn();
      await using _screen = await render(
        <ThemeImportDialog
          open
          onOpenChange={onOpenChange}
          onImported={() => true}
          onImportedMany={() => {}}
        />,
      );
      await userEvent.upload(
        document.querySelector<HTMLInputElement>('input[type="file"]')!,
        githubBatch,
      );

      if (alreadyInstalled) {
        await expect.element(page.getByText("Already installed")).toBeVisible();
      } else {
        await vi.waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
      }
      expect(getCustomThemes().map((theme) => [theme.id, theme.label])).toEqual([
        ["github", "GitHub"],
        ["github-2", "GitHub 2"],
      ]);
      if (!alreadyInstalled) expect(getCustomThemes()[0]!.variants?.dark).toBeDefined();
    },
  );
});
