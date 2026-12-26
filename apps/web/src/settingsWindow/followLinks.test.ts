import { createMemoryHistory } from "@tanstack/react-router";
import { expect, it } from "vite-plus/test";

import { followLinks } from "./followLinks";

it("drops a link whose page loads until after a newer choice", async () => {
  const history = createMemoryHistory({ initialEntries: ["/start"] });
  const loads = new Map<string, () => void>();
  let ask = (_href: string) => {};
  const stop = followLinks({
    history,
    onLink: (go) => {
      ask = go;
      return () => {};
    },
    load: (href) => new Promise<void>((resolve) => loads.set(href, resolve)),
    open: (href) => history.push(href),
  });
  const loaded = async (href: string) => {
    loads.get(href)?.();
    await Promise.resolve();
    await Promise.resolve();
  };

  ask("/slow");
  history.push("/clicked");
  await loaded("/slow");
  expect(history.location.pathname).toBe("/clicked");

  ask("/slow");
  ask("/newer");
  await loaded("/newer");
  await loaded("/slow");
  expect(history.location.pathname).toBe("/newer");

  ask("/slow");
  history.back();
  await loaded("/slow");
  expect(history.location.pathname).toBe("/clicked");

  ask("/slow");
  history.replace("/redirected");
  await loaded("/slow");
  expect(history.location.pathname).toBe("/slow");
  stop();
});
