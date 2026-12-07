import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { createLinkedEnvironmentAutoAdder } from "./linkedEnvironmentAutoAdd.ts";

const id = (name: string) => EnvironmentId.make(`environment-${name}`);
const link = (name: string) => ({ environmentId: id(name), label: name });

function recorder(onConnect?: (label: string) => void) {
  const calls: string[] = [];
  let running = 0;
  let overlapped = false;
  const add = createLinkedEnvironmentAutoAdder(async (via, target) => {
    running += 1;
    overlapped ||= running > 1;
    await Promise.resolve();
    calls.push(`${via}>${target.label}`);
    onConnect?.(target.label);
    running -= 1;
    if (target.label === "fail") throw new Error("offline");
    return { type: "connected" };
  });
  return { add, calls, overlapped: () => overlapped };
}

describe("createLinkedEnvironmentAutoAdder", () => {
  it("adds wanted machines one at a time, each link once, and keeps going after a failure", async () => {
    const { add, calls, overlapped } = recorder();
    const isWanted = (environmentId: EnvironmentId) => environmentId !== id("saved");
    add({
      viaEnvironmentId: id("a"),
      links: [link("a"), link("fail"), link("saved"), link("c")],
      isWanted,
    });
    add({ viaEnvironmentId: id("a"), links: [link("c")], isWanted });
    // The same machine through another environment is a different link, so it is tried too.
    await add({ viaEnvironmentId: id("b"), links: [link("c")], isWanted });

    expect(calls).toEqual([`${id("a")}>fail`, `${id("a")}>c`, `${id("b")}>c`]);
    expect(overlapped()).toBe(false);
  });

  it("skips queued machines that stopped being wanted, and tries them again later", async () => {
    let enabled = true;
    const { add, calls } = recorder(() => {
      enabled = false;
    });
    const isWanted = () => enabled;
    await add({ viaEnvironmentId: id("a"), links: [link("first"), link("second")], isWanted });
    expect(calls).toEqual([`${id("a")}>first`]);

    enabled = true;
    await add({ viaEnvironmentId: id("a"), links: [link("second")], isWanted });
    expect(calls).toEqual([`${id("a")}>first`, `${id("a")}>second`]);
  });
});
