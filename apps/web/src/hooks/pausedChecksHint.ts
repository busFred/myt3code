import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { getMessages, msg } from "gt-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";

import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { serverEnvironment } from "../state/server";

/** The server tells right after the settle which checks it pauses; an older one never does. */
const ANSWER_WITHIN_MS = 5_000;

/** Says once which repeating checks a settle paused, with the way to let them run on. */
export function showPausedChecksHint(
  target: ScopedThreadRef,
  keepRunning: (tasks: ReadonlyArray<ScheduledTask>) => void,
) {
  let stop = () => {};
  let done = false;
  const finish = () => {
    done = true;
    clearTimeout(timeout);
    stop();
  };
  const timeout = setTimeout(finish, ANSWER_WITHIN_MS);
  stop = appAtomRegistry.subscribe(
    serverEnvironment.scheduledTasksLive({ environmentId: target.environmentId, input: {} }),
    (result) => {
      const tasks = AsyncResult.getOrElse(result, () => null)?.tasks ?? [];
      const paused = tasks.filter(
        (task) => task.threadId === target.threadId && task.pausedWhileSettled === true,
      );
      if (done || paused.length === 0) return;
      finish();
      void getMessages().then((m) => {
        const [first] = paused;
        const id = toastManager.add(
          stackedThreadToast({
            type: "info",
            title:
              paused.length === 1 && first !== undefined
                ? m(msg`"${{ title: first.title }}" is paused while the thread is settled`)
                : m(
                    msg`${{ count: paused.length }} automations are paused while the thread is settled`,
                  ),
            actionProps: {
              children: m(msg("Keep running")),
              onClick: () => {
                toastManager.close(id);
                keepRunning(paused);
              },
            },
          }),
        );
      });
    },
    { immediate: true },
  );
  if (done) stop();
}
