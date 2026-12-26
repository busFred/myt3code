import { assert, describe, it } from "@effect/vitest";
import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";

import { Provider, Story, Thread } from "../testkit/story/Story.ts";

type Ref = ReturnType<typeof Thread.ref>;

describe("Spec: One turn for everything that waits", () => {
  const waitsForTurnEnd = {
    codex: { driver: "codex", capabilities: { turns: { supportsActiveSteering: false } } },
  } as const;
  const fromLead = {
    createdBy: "agent",
    creationSource: "mcp",
    senderThreadId: Thread.ref("lead"),
  } as const;
  const commandDone = {
    createdBy: "agent",
    creationSource: "server",
    notification: {
      source: { kind: "command" },
      outcome: "completed",
      summary: "Command finished",
    },
  } as const;
  const refs = (name: string) => ({
    parent: Thread.ref(name),
    first: Thread.ref(`${name}-first`),
    second: Thread.ref(`${name}-second`),
  });
  const finishes = (child: Ref, text: string) => [
    Story.emit(Provider.assistantMessage(child, text)),
    Story.emit(Provider.turnCompleted(child)),
  ];
  /** Two results wait, each from a subagent that another turn of `parent` started. */
  const twoWaitingResults = ({ parent, first, second }: ReturnType<typeof refs>) => [
    Story.runningTurn(parent, "one"),
    Story.when(Thread.delegate(parent, "first job", { as: first })),
    Story.turnStarts(first),
    Story.emit(Provider.turnCompleted(parent)),
    Story.when(Thread.send(parent, "two")),
    Story.turnStarts(parent, "two"),
    Story.when(Thread.delegate(parent, "second job", { as: second })),
    Story.turnStarts(second),
    ...finishes(first, "RESULT_ONE"),
    ...finishes(second, "RESULT_TWO"),
    Story.runs(parent, ["completed", "running", "queued", "queued"]),
  ];
  const deliveries = (projection: OrchestrationV2ThreadProjection) =>
    projection.subagents.map((task) => task.completionDelivery?.state);
  const both = /RESULT_ONE[\s\S]*RESULT_TWO/;

  it.effect(
    "starts results, finished commands and agents' messages together, not the user's",
    () => {
      const threads = refs("joined");
      const { parent } = threads;
      return Story.make({ name: "joined", providers: waitsForTurnEnd })(
        ...twoWaitingResults(threads),
        Story.when(Thread.queue(parent, "FROM_LEAD", fromLead), Thread.queue(parent, "USER")),
        Story.advance("1 second"),
        Story.when(
          Thread.queue(parent, "COMMAND_DONE", commandDone),
          Thread.queue(parent, "AFTER_USER", fromLead),
        ),
        Story.emit(Provider.turnCompleted(parent)),
        Story.turnStarts(
          parent,
          /^\[T3 Code: 3 queued messages from T3 Code and other agents, not the user(?![\s\S]*USER)[\s\S]*RESULT_ONE[\s\S]*RESULT_TWO[\s\S]*FROM_LEAD[\s\S]*COMMAND_DONE$/,
        ),
        Story.emit(Provider.turnCompleted(parent)),
        Story.turnStarts(parent, "USER"),
        Story.projection(parent, (projection) => {
          assert.deepEqual(deliveries(projection), ["delivered", "delivered"]);
        }),
        Story.emit(Provider.turnCompleted(parent)),
        Story.turnStarts(parent, /AFTER_USER$/),
        Story.emit(Provider.turnCompleted(parent)),
      );
    },
  );

  it.effect("leaves out a result read before the turn, and delivers none again after Stop", () => {
    const threads = refs("joined-read");
    const { parent, first } = threads;
    return Story.make({ name: "joined-read", providers: waitsForTurnEnd })(
      ...twoWaitingResults(threads),
      Story.when(Thread.queue(parent, "FROM_LEAD", fromLead)),
      Story.when(Thread.acknowledgeDelegated(parent, first)),
      Story.emit(Provider.turnCompleted(parent)),
      Story.turnStarts(parent, /^(?![\s\S]*RESULT_ONE)[\s\S]*RESULT_TWO[\s\S]*FROM_LEAD$/),
      Story.when(Thread.interrupt(parent)),
      Story.turnInterrupts(parent),
      Story.projection(parent, (projection) => {
        assert.notInclude(deliveries(projection), "claimed");
        assert.notInclude(deliveries(projection), "pending");
      }),
      Story.advance("10 minutes"),
    );
  });

  it.effect.each(["running", "starting", "not continued"] as const)(
    "a restart that cuts a joined turn while it is %s loses and repeats nothing",
    (state) => {
      const name = `joined-restart-${state.replace(" ", "-")}`;
      const threads = refs(name);
      const { parent } = threads;
      const joined = /RESULT_ONE[\s\S]*RESULT_TWO[\s\S]*FROM_LEAD$/;
      return Story.make({
        name,
        providers: waitsForTurnEnd,
        continueThreadsAfterServerUpdate: state !== "not continued",
      })(
        ...twoWaitingResults(threads),
        Story.when(Thread.queue(parent, "FROM_LEAD", fromLead)),
        Story.emit(Provider.turnCompleted(parent)),
        ...(state === "starting"
          ? [
              Story.call(Provider.startTurn, { threadId: parent, text: joined }),
              Story.reconcile("startup", { abortInFlightCalls: true }),
              Story.turnStarts(parent, joined),
            ]
          : [
              Story.turnStarts(parent, joined),
              Story.reconcile("startup"),
              Story.turnStarts(
                parent,
                state === "running" ? /^Continue where you left off/ : /RESULT_ONE/,
              ),
            ]),
        Story.emit(Provider.turnCompleted(parent)),
        ...(state === "not continued"
          ? [Story.turnStarts(parent, /RESULT_TWO/), Story.emit(Provider.turnCompleted(parent))]
          : []),
        Story.projection(parent, (projection) => {
          assert.deepEqual(deliveries(projection), ["delivered", "delivered"]);
        }),
      );
    },
  );

  it.effect("offers every joined result again when the provider refuses the turn", () => {
    const threads = refs("joined-refused");
    const { parent } = threads;
    return Story.make({ name: "joined-refused", providers: waitsForTurnEnd })(
      ...twoWaitingResults(threads),
      Story.emit(Provider.turnCompleted(parent)),
      Story.call(Provider.startTurn, { threadId: parent, text: both }),
      Story.fail(Provider.startTurn, Provider.startError("busy", { refusedBeforePrompt: true })),
      Story.advance("1 minute"),
      Story.turnStarts(parent, /RESULT_ONE/),
      Story.emit(Provider.turnCompleted(parent)),
      Story.turnStarts(parent, /RESULT_TWO/),
      Story.emit(Provider.turnCompleted(parent)),
      Story.projection(parent, (projection) => {
        assert.deepEqual(deliveries(projection), ["delivered", "delivered"]);
      }),
    );
  });

  it.effect(
    "keeps a lead's follow-up open while one turn of the lead reads several results",
    () => {
      const top = Thread.ref("joined-top");
      const lead = Thread.ref("joined-lead");
      const [first, second] = [Thread.ref("joined-lead-first"), Thread.ref("joined-lead-second")];
      return Story.make({ name: "joined-lead", providers: waitsForTurnEnd })(
        Story.runningTurn(top, "one"),
        Story.when(Thread.delegate(top, "lead this", { as: lead })),
        Story.turnStarts(lead),
        Story.when(Thread.delegate(lead, "first job", { as: first })),
        Story.turnStarts(first),
        Story.when(Thread.delegate(lead, "second job", { as: second })),
        Story.turnStarts(second),
        ...finishes(first, "RESULT_ONE"),
        Story.when(Thread.queue(lead, "FROM_LEAD", fromLead)),
        ...finishes(second, "RESULT_TWO"),
        ...finishes(lead, "LEAD_WAITS"),
        Story.turnStarts(lead, /RESULT_ONE[\s\S]*RESULT_TWO[\s\S]*FROM_LEAD$/),
        Story.runs(top, ["running"]),
        ...finishes(lead, "LEAD_DONE"),
        Story.runs(top, ["running", "queued"]),
        Story.emit(Provider.turnCompleted(top)),
        Story.turnStarts(top, /LEAD_DONE/),
        Story.emit(Provider.turnCompleted(top)),
      );
    },
  );

  it.effect("shows several long results in the space of one and names the rest", () => {
    const threads = refs("joined-long");
    const { parent, first, second } = threads;
    return Story.make({ name: "joined-long", providers: waitsForTurnEnd })(
      Story.runningTurn(parent, "one"),
      Story.when(Thread.delegate(parent, "first job", { as: first })),
      Story.turnStarts(first),
      Story.emit(Provider.turnCompleted(parent)),
      Story.when(Thread.send(parent, "two")),
      Story.turnStarts(parent, "two"),
      Story.when(Thread.delegate(parent, "second job", { as: second })),
      Story.turnStarts(second),
      ...finishes(first, `RESULT_ONE ${"a".repeat(9_000)}`),
      ...finishes(second, `RESULT_TWO ${"b".repeat(9_000)}`),
      Story.emit(Provider.turnCompleted(parent)),
      Story.turnStarts(
        parent,
        /^(?![\s\S]*RESULT_TWO)[\s\S]*RESULT_ONE[\s\S]*Use task_status with taskId \S+ to read the result\.$/,
      ),
      Story.emit(Provider.turnCompleted(parent)),
    );
  });
});
