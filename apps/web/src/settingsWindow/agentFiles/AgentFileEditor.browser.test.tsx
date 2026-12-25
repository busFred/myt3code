import "~/index.css";

import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { AgentFileEditor } from "./AgentFileEditor";

/** The text's own element, which stands in the editor's shadow root. */
function editable(): HTMLElement {
  const roots: Array<Document | ShadowRoot> = [document];
  for (const root of roots) {
    const found = root.querySelector<HTMLElement>('[contenteditable="true"]');
    if (found) return found;
    for (const { shadowRoot } of root.querySelectorAll("*")) if (shadowRoot) roots.push(shadowRoot);
  }
  throw new Error("Nothing can be edited.");
}

it("takes text for a file that does not exist yet", async () => {
  const onChange = vi.fn<(text: string) => void>();
  await using _screen = await render(
    <div className="flex h-80">
      <AgentFileEditor name="AGENTS.md" text="" editable onChange={onChange} />
    </div>,
  );
  const text = await vi.waitFor(editable, 5_000);
  await userEvent.click(text, { position: { x: 20, y: 6 } });
  await userEvent.keyboard("Be brief.");
  await vi.waitFor(() => expect(onChange.mock.lastCall?.[0].trim()).toBe("Be brief."), 5_000);
});
