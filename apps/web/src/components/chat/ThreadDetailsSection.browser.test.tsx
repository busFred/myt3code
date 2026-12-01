import "~/index.css";

import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { ThreadDetailsSection } from "./ThreadDetailsSection";

function List({ items }: { items: ReadonlyArray<string> }) {
  return (
    <ul>
      {items.map((item) => (
        <li key={item}>{item}</li>
      ))}
    </ul>
  );
}

it("folds a list section from its heading and keeps the choice for every thread", async () => {
  localStorage.clear();
  const items = ["Godot physics", "Articulated bus", "Rapid tool"];
  {
    await using _screen = await render(
      <ThreadDetailsSection
        headingId="thread-details-test-heading"
        title="Side chats"
        itemCount={3}
      >
        <List items={items} />
      </ThreadDetailsSection>,
      { router: false },
    );
    const toggle = page.getByRole("button", { name: /^Side chats/ });
    await expect.element(toggle).toHaveAttribute("aria-expanded", "true");
    await expect.element(page.getByText("Articulated bus")).toBeVisible();

    await toggle.click();
    await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
    await expect.element(page.getByText("Articulated bus")).not.toBeInTheDocument();
    await expect.element(toggle).toHaveTextContent("Side chats3");
  }
  // Another thread mounts the section afresh and finds it folded.
  await using _screen = await render(
    <ThreadDetailsSection headingId="thread-details-test-heading" title="Side chats" itemCount={2}>
      <List items={items.slice(0, 2)} />
    </ThreadDetailsSection>,
    { router: false },
  );
  const toggle = page.getByRole("button", { name: /^Side chats/ });
  await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
  await toggle.click();
  await expect.element(page.getByText("Articulated bus")).toBeVisible();
});

it("never folds a single item or a section whose heading is hidden", async () => {
  localStorage.clear();
  localStorage.setItem("t3code.threadDetailsCollapsed.thread-details-one-heading", "true");
  localStorage.setItem("t3code.threadDetailsCollapsed.thread-details-hidden-heading", "true");
  await using _screen = await render(
    <>
      <ThreadDetailsSection
        headingId="thread-details-one-heading"
        title="Automations"
        itemCount={1}
      >
        <List items={["Rules check"]} />
      </ThreadDetailsSection>
      <ThreadDetailsSection
        headingId="thread-details-hidden-heading"
        title="Lineage"
        itemCount={5}
        showHeading={false}
      >
        <List items={["Previous agents"]} />
      </ThreadDetailsSection>
    </>,
    { router: false },
  );
  await expect.element(page.getByText("Rules check")).toBeVisible();
  await expect.element(page.getByText("Previous agents")).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Automations" })).not.toBeInTheDocument();
});
