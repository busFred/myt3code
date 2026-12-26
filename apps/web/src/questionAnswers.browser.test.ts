import { expect, it, onTestFinished, vi } from "vite-plus/test";

import { usePendingUserInputAnswers, usePendingUserInputQuestionIndex } from "./questionAnswers";
import { holdsUnsentText } from "./workSavers";

const KEY = JSON.stringify(["machine", "thread", "request"]);

it("still has a typed answer after the page is loaded again, until the answer is gone", async () => {
  onTestFinished(() => usePendingUserInputAnswers.setState({}, true));
  usePendingUserInputAnswers.setState({ [KEY]: { first: { customAnswer: "Half" } } });
  usePendingUserInputQuestionIndex.setState({ [KEY]: 1 });

  vi.resetModules();
  const reloaded = await import("./questionAnswers");
  expect(reloaded.usePendingUserInputAnswers.getState()[KEY]?.first?.customAnswer).toBe("Half");
  expect(reloaded.usePendingUserInputQuestionIndex.getState()[KEY]).toBe(1);

  reloaded.usePendingUserInputAnswers.setState({}, true);
  vi.resetModules();
  expect((await import("./questionAnswers")).usePendingUserInputAnswers.getState()).toEqual({});
});

it("counts an answer as unsaved only while storage refuses it", () => {
  const refuses = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("full", "QuotaExceededError");
  });
  onTestFinished(() => {
    refuses.mockRestore();
    usePendingUserInputAnswers.setState({}, true);
  });
  usePendingUserInputAnswers.setState({ [KEY]: { first: { customAnswer: "Half" } } });
  expect(holdsUnsentText()).toBe(true);

  refuses.mockRestore();
  expect(holdsUnsentText()).toBe(false);
});
