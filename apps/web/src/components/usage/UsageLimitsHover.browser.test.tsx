import "~/index.css";

import { ServerProvider } from "@t3tools/contracts";
import type { LimitPresentations } from "@t3tools/shared/usageLimits";
import * as Schema from "effect/Schema";
import { Atom } from "effect/reactivity";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { CLAUDE_PROVIDER, CODEX_PROVIDER, ENVIRONMENT_ID } from "../../../test/fakeEnvironment";
import { render } from "../../../test/render";
import { Button } from "../ui/button";
import { UsageLimitsHover } from "./UsageLimitsHover";

const decodeProvider = Schema.decodeUnknownSync(ServerProvider);

function provider(
  fixture: typeof CODEX_PROVIDER,
  instanceId: string,
  usedPercent: number,
  resetsAt = "2099-01-01T12:00:00.000Z",
) {
  return decodeProvider({
    ...fixture,
    instanceId,
    usageLimits: {
      checkedAt: "2026-01-01T12:00:00.000Z",
      windows: [{ id: "weekly", kind: "weekly", label: "Week", usedPercent, resetsAt }],
    },
  });
}

const presentationsAtom = Atom.make<LimitPresentations>(
  new Map([
    [
      ENVIRONMENT_ID,
      {
        entry: { target: { label: "Local" } },
        serverConfig: {
          providers: [
            provider(CLAUDE_PROVIDER, "claude", 40),
            provider(CODEX_PROVIDER, "codex-one", 63),
            provider(CODEX_PROVIDER, "codex-two", 93),
            provider(CODEX_PROVIDER, "codex-expired", 100, "2000-01-01T12:00:00.000Z"),
          ],
        },
      },
    ],
  ]),
);

it("defaults to the tightest provider, shows its segments, and reopens on the chosen provider", async () => {
  await using screen = await render(
    <div className="flex gap-20 pt-60">
      <UsageLimitsHover trigger={<Button>Usage</Button>} presentationsAtom={presentationsAtom} />
      <Button>Outside</Button>
    </div>,
  );
  const trigger = screen.getByRole("button", { name: "Usage", exact: true });
  const hover = page.getByRole("region", { name: "Usage limits" });
  await trigger.hover();
  await expect.element(hover.getByText("Week · 78% used")).toBeVisible();
  const segments = hover.getByRole("img", { name: /% used|Waiting to refresh/ });
  await expect.element(segments.nth(0)).toBeVisible();
  expect(segments.elements()).toHaveLength(3);
  expect(hover.getByRole("img", { name: "63% used" }).element().firstElementChild).toHaveStyle({
    width: "63%",
  });
  expect(hover.getByRole("img", { name: "93% used" }).element().firstElementChild).toHaveStyle({
    width: "93%",
  });
  expect(hover.getByRole("img", { name: "Waiting to refresh" }).element()).toBeEmptyDOMElement();

  await hover.getByRole("button", { name: "Codex · 3 accounts" }).click();
  await page.getByRole("menuitemradio", { name: /Claude.*1 account/ }).click();
  await expect.element(hover.getByText("Week · 40% used")).toBeVisible();
  expect(segments.elements()).toHaveLength(1);

  await screen.getByRole("button", { name: "Outside" }).hover();
  await expect.element(hover).not.toBeInTheDocument();
  await trigger.hover();
  await expect.element(hover.getByText("Week · 40% used")).toBeVisible();
});
