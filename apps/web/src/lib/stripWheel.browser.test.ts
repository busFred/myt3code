import { expect, it } from "vite-plus/test";

import { scrollStripByWheel } from "./stripWheel";

function makeStrip(dir: "ltr" | "rtl", content: string) {
  const strip = document.body.appendChild(document.createElement("div"));
  strip.dir = dir;
  strip.style.cssText = "width: 100px; overflow-x: auto";
  strip.innerHTML = `<div style="width: ${content}; height: 10px"></div>`;
  const stop = scrollStripByWheel(strip);
  const wheel = (init: WheelEventInit) => {
    const event = new WheelEvent("wheel", { cancelable: true, ...init });
    strip.dispatchEvent(event);
    return [strip.scrollLeft, event.defaultPrevented];
  };
  return { wheel, [Symbol.dispose]: () => (stop(), strip.remove()) };
}

it("scrolls tabs that do not fit, and leaves a sideways move alone", () => {
  using strip = makeStrip("ltr", "300px");
  expect(strip.wheel({ deltaY: 50 })).toEqual([50, true]);
  expect(strip.wheel({ deltaX: 40, deltaY: 5 })).toEqual([50, false]);
  expect(strip.wheel({ deltaY: 50, ctrlKey: true })).toEqual([50, false]);
  expect(strip.wheel({ deltaY: -80 })).toEqual([0, true]);
  expect(strip.wheel({ deltaY: -80 })).toEqual([0, false]);
  using fitting = makeStrip("ltr", "50px");
  expect(fitting.wheel({ deltaY: 50 })).toEqual([0, false]);
  using rtl = makeStrip("rtl", "300px");
  expect(rtl.wheel({ deltaY: 50 })).toEqual([-50, true]);
});
