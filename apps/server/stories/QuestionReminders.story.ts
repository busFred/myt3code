import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { QUESTION_REMINDER_TEXT } from "../src/orchestration-v2/QuestionReminder.ts";
import { Provider, Story, Thread } from "../testkit/story/Story.ts";

const ASKS = "The tests pass.\n\nShould I merge it?";
const REMINDER = /nobody is told about it/;

type Ref = ReturnType<typeof Thread.ref>;
const endsWith = (thread: Ref, reply: string) => [
  Story.emit(Provider.assistantMessage(thread, reply)),
  Story.emit(Provider.turnCompleted(thread)),
];

const REMINDS = { settings: { remindUnaskedQuestions: true } };

describe("Spec: A question needs a card", () => {
  it.effect("sends the agent back once, in the write that ends the turn", () => {
    const thread = Thread.ref("remind-once");
    return Story.make({ ...REMINDS, name: "remind-once" })(
      Story.runningTurn(thread, "check it"),
      ...endsWith(thread, ASKS),
      Story.shell(thread, (shell) => assert.equal(shell.status, "running")),
      Story.turnStarts(thread, REMINDER),
      Story.events(thread, (events) => {
        const ended = events.findIndex(
          (event) => event.type === "run.updated" && event.payload.status === "completed",
        );
        const created = events.findIndex(
          (event) => event.type === "run.created" && event.payload.ordinal === 2,
        );
        assert.isBelow(ended, created);
        assert.isTrue(
          events.slice(ended, created).every((event) => event.type !== "checkpoint.captured"),
        );
      }),
      Story.projection(thread, (projection) => {
        const shown = projection.turnItems.find((item) => item.type === "notification");
        assert.equal(shown?.type === "notification" ? shown.detail : null, QUESTION_REMINDER_TEXT);
      }),
      // Its own answer asks again.
      ...endsWith(thread, ASKS),
      Story.runs(thread, ["completed", "completed"]),
      Story.when(Thread.send(thread, "yes")),
      Story.turnStarts(thread, "yes"),
      ...endsWith(thread, "Merged. Shall I delete the branch?"),
      Story.turnStarts(thread, REMINDER),
      Story.emit(Provider.turnCompleted(thread)),
    );
  });

  it.effect.each(["blocking", "open"] as const)(
    "leaves a question with a card alone: %s",
    (card) => {
      const thread = Thread.ref(`remind-card-${card}`);
      return Story.make({ ...REMINDS, name: `remind-card-${card}` })(
        Story.runningTurn(thread, "check it"),
        Story.emit(Provider.userInputRequest(thread, { id: "ask", responseMode: "message" })),
        ...(card === "open"
          ? [
              ...endsWith(thread, "I go on meanwhile."),
              Story.when(Thread.send(thread, "how far are you")),
              Story.turnStarts(thread, "how far are you"),
            ]
          : []),
        ...endsWith(thread, ASKS),
        Story.runs(thread, card === "open" ? ["completed", "completed"] : ["completed"]),
      );
    },
  );

  it.effect("never sends back a subagent", () => {
    const parent = Thread.ref("remind-parent");
    const child = Thread.ref("remind-child");
    return Story.make({ ...REMINDS, name: "remind-child" })(
      Story.runningTurn(parent, "delegate"),
      Story.when(Thread.delegate(parent, "job", { as: child })),
      Story.turnStarts(child),
      Story.emit(Provider.turnCompleted(parent)),
      ...endsWith(child, ASKS),
      Story.runs(child, ["completed"]),
      Story.turnStarts(parent, /Should I merge it/),
      Story.emit(Provider.turnCompleted(parent)),
    );
  });

  it.effect.each(["failed", "stopped", "off"] as const)(
    "leaves the turn as it ended: %s",
    (end) => {
      const thread = Thread.ref(`remind-${end}`);
      return Story.make({
        name: `remind-${end}`,
        settings: { remindUnaskedQuestions: end !== "off" },
      })(
        Story.runningTurn(thread, "check it"),
        Story.emit(Provider.assistantMessage(thread, ASKS)),
        ...(end === "stopped"
          ? [Story.when(Thread.interrupt(thread)), Story.turnInterrupts(thread)]
          : [
              Story.emit(
                end === "failed"
                  ? Provider.turnFailed(thread, { message: "broken" })
                  : Provider.turnCompleted(thread),
              ),
            ]),
        Story.runs(thread, [
          end === "failed" ? "failed" : end === "stopped" ? "interrupted" : "completed",
        ]),
      );
    },
  );

  it.effect("lets the user's waiting message answer instead", () => {
    const thread = Thread.ref("remind-user");
    return Story.make({ ...REMINDS, name: "remind-user" })(
      Story.runningTurn(thread, "check it"),
      Story.when(Thread.queue(thread, "merge it when green")),
      ...endsWith(thread, ASKS),
      Story.turnStarts(thread, "merge it when green"),
      Story.emit(Provider.turnCompleted(thread)),
      Story.runs(thread, ["completed", "completed"]),
    );
  });

  it.effect("shares one turn with a result that waits", () => {
    const parent = Thread.ref("remind-joined");
    const child = Thread.ref("remind-joined-child");
    return Story.make({
      ...REMINDS,
      name: "remind-joined",
      providers: { codex: { capabilities: { turns: { supportsActiveSteering: false } } } },
    })(
      Story.runningTurn(parent, "delegate"),
      Story.when(Thread.delegate(parent, "job", { as: child })),
      Story.turnStarts(child),
      ...endsWith(child, "RESULT"),
      ...endsWith(parent, ASKS),
      Story.turnStarts(parent, /(?=[\s\S]*RESULT)(?=[\s\S]*nobody is told about it)/),
      // The joined turn answered the reminder too.
      ...endsWith(parent, ASKS),
      Story.projection(parent, (projection) => {
        assert.isFalse(projection.runs.some((run) => run.status === "queued"));
      }),
    );
  });

  it.effect("keeps a reminder that waited while the server stopped", () => {
    const thread = Thread.ref("remind-stopped");
    let stopping = true;
    return Story.make({
      ...REMINDS,
      name: "remind-stopped",
      wrapProjectionStore: (store) => ({
        ...store,
        canStartQueuedRun: (threadId) =>
          stopping ? Effect.succeed(false) : store.canStartQueuedRun(threadId),
      }),
    })(
      Story.runningTurn(thread, "check it"),
      ...endsWith(thread, ASKS),
      Story.runs(thread, ["completed", "queued"]),
      Story.shell(thread, (shell) => {
        // No list or notification takes this for finished.
        assert.equal(shell.status, "queued");
        assert.isNull(shell.latestRunCompletedAt);
        stopping = false;
      }),
      Story.reconcile("startup"),
      Story.resumeQueuedRuns(),
      Story.turnStarts(thread, REMINDER),
      Story.emit(Provider.turnCompleted(thread)),
      Story.runs(thread, ["completed", "completed"]),
    );
  });

  it.effect("leaves the reminder out once the user wrote", () => {
    const thread = Thread.ref("remind-late-user");
    let busy = true;
    return Story.make({
      ...REMINDS,
      name: "remind-late-user",
      wrapProjectionStore: (store) => ({
        ...store,
        canStartQueuedRun: (threadId) =>
          busy ? Effect.succeed(false) : store.canStartQueuedRun(threadId),
      }),
    })(
      Story.runningTurn(thread, "check it"),
      ...endsWith(thread, ASKS),
      Story.runs(thread, ["completed", "queued"]),
      Story.shell(thread, () => {
        busy = false;
      }),
      Story.when(Thread.send(thread, "yes, merge")),
      Story.turnStarts(thread, "yes, merge"),
      Story.emit(Provider.turnCompleted(thread)),
      Story.runs(thread, ["completed", "cancelled", "completed"]),
    );
  });

  it.effect("sends a reminder again that a restart cut at its start", () => {
    const thread = Thread.ref("remind-cut");
    return Story.make({ ...REMINDS, name: "remind-cut", continueThreadsAfterServerUpdate: true })(
      Story.runningTurn(thread, "check it"),
      ...endsWith(thread, ASKS),
      Story.call(Provider.startTurn, { threadId: thread }),
      Story.reconcile("startup", { abortInFlightCalls: true }),
      Story.turnStarts(thread, REMINDER),
      Story.emit(Provider.turnCompleted(thread)),
      Story.runs(thread, ["completed", "completed"]),
    );
  });

  it.effect("reminds once across a restart", () => {
    const thread = Thread.ref("remind-restart");
    return Story.make({
      ...REMINDS,
      name: "remind-restart",
      continueThreadsAfterServerUpdate: true,
    })(
      Story.runningTurn(thread, "check it"),
      ...endsWith(thread, ASKS),
      Story.turnStarts(thread, REMINDER),
      Story.reconcile("startup"),
      Story.turnStarts(thread),
      ...endsWith(thread, ASKS),
      Story.projection(thread, (projection) => {
        assert.lengthOf(
          projection.messages.filter((message) => message.text === QUESTION_REMINDER_TEXT),
          1,
        );
        assert.isFalse(projection.runs.some((run) => run.status === "queued"));
      }),
    );
  });
});
