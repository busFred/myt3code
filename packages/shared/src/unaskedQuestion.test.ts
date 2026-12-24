import { describe, expect, it } from "vite-plus/test";

import { endsWithQuestion } from "./unaskedQuestion.ts";

describe("endsWithQuestion", () => {
  it.each([
    ["a plain question at the end", "The tests pass.\n\nShould I merge it?"],
    ["a question with a view after it", "Done.\n\nMerge now? I would wait for the Windows run."],
    [
      "options under the question",
      "Two ways are left.\n\nWhich one do you want?\n\n1. Keep it\n2. Drop it",
    ],
    ["options with a colon", "**Which one do you want?**:\n\n- Keep it\n\n- Drop it"],
    [
      "a last list of open questions",
      "Open points:\n\n- Is the old name still used?\n- The icon is missing",
    ],
    [
      "a question about code and a link",
      "Should I delete `a?.b` and close [PR 12](https://x.test/12)?",
    ],
    ["a question about an address", "Is it still https://x.test/a?b=1?"],
    ["a table after the question", "Which row is right?\n\n| a | b |\n| - | - |\n| 1 | 2 |"],
    ["bold, and full-width and Arabic marks", "Fertig.\n\n**本当に消しますか？**"],
    ["an Arabic question", "انتهى.\n\nهل أكمل؟"],
  ])("asks: %s", (_name, reply) => {
    expect(endsWithQuestion(reply)).toBe(true);
  });

  it.each([
    ["no question", "Merged. Nothing is left."],
    ["a question answered further down", "Should it be on by default?\n\nI left it off."],
    ["a rhetorical heading", "Fixed.\n\n## What changed?\nThe cache is read once."],
    ["Why? Because", "It was slow. Why? Because every row was read twice."],
    ["a longer one with because", "Why does it matter? Because the phone app reads it."],
    ["The catch?", "It works. The catch? It needs a restart."],
    ["the user's question in quotes", 'You asked "can it run offline?" and it can.'],
    ["a block quote", "Answered:\n\n> Can it run offline?"],
    [
      "an address with a query",
      "See https://x.test/list?page=2 and [the list](https://x.test/?a=1).",
    ],
    ["code", "Use `a?.b` or `ok ? 1 : 2`.\n\n```ts\nconst ask = 'really?';\n```"],
    ["an open code block", "Run this:\n\n```sh\necho 'sure?'"],
    ["code outside code marks", "The field is now name?: string (?) everywhere."],
    ["a table cell", "Result:\n\n| Check | Works? |\n| - | - |\n| Merge | yes |"],
    [
      "a list after an answered question",
      "Is it safe? Yes, checked on both.\n\n- Linux\n- Windows",
    ],
  ])("does not ask: %s", (_name, reply) => {
    expect(endsWithQuestion(reply)).toBe(false);
  });
});
