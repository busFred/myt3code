import { expect, it } from "vite-plus/test";

import { splitQuestionContext } from "./questionContext.ts";

it("cuts a card's Markdown at the HTML pages it shows, outside code", () => {
  const code = "```md\n![Not a page](/tmp/code.html)\n```";
  expect(
    splitQuestionContext(
      `Intro ![a picture](/tmp/a.png)\n![Look](/tmp/look.html)\n\n${code}\n![](<C:\\my pages\\b.html>)`,
    ),
  ).toEqual([
    { type: "markdown", markdown: "Intro ![a picture](/tmp/a.png)" },
    { type: "page", title: "Look", path: "/tmp/look.html" },
    { type: "markdown", markdown: code },
    { type: "page", title: "Page", path: "C:\\my pages\\b.html" },
  ]);
});
