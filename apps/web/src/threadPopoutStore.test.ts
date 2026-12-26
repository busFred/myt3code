import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it, onTestFinished } from "vite-plus/test";

import {
  setMainHoldsChat,
  threadPopoutWindow,
  useThreadPopoutStore,
  type WindowPopout,
} from "./threadPopoutStore";

it("uses the window in use for a chat open in several, then the main one", () => {
  const threadRef = {
    environmentId: EnvironmentId.make("env"),
    threadId: ThreadId.make("thread"),
  };
  const popout = (key: string, holdsChat = true) =>
    ({ key, threadRef: null, window: { key }, panes: { holdsChat: () => holdsChat } }) as never;
  const popouts: WindowPopout[] = [popout("one"), popout("two"), popout("without", false)];
  const windowFrom = (workingKey: string | null) => {
    useThreadPopoutStore.setState({ popouts, workingKey });
    return threadPopoutWindow(threadRef);
  };
  const stop = setMainHoldsChat(() => true);
  onTestFinished(() => {
    stop();
    useThreadPopoutStore.setState({ popouts: [], workingKey: null });
  });

  expect(windowFrom("two")).toBe(popouts[1]!.window);
  expect(windowFrom("without")).toBeUndefined();
  expect(windowFrom(null)).toBeUndefined();
  stop();
  expect(windowFrom(null)).toBe(popouts[0]!.window);
});
