import { assert, describe, it } from "@effect/vitest";
import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";

import { Provider, Story, Thread } from "../testkit/story/Story.ts";

type Ref = ReturnType<typeof Thread.ref>;

describe("Spec: Results held for an idle parent", () => {
  const fromLead = {
    createdBy: "agent",
    creationSource: "mcp",
    senderThreadId: Thread.ref("lead"),
    deliveryIntent: "auto",
  } as const;
  const finishes = (child: Ref, text: string) => [
    Story.emit(Provider.assistantMessage(child, text)),
    Story.emit(Provider.turnCompleted(child)),
  ];
  /** An idle parent whose three subagents still work. */
  const threeAtWork = (name: string) => {
    const parent = Thread.ref(name);
    const children = ["a", "b", "c"].map((child) => Thread.ref(`${name}-${child}`)) as [
      Ref,
      Ref,
      Ref,
    ];
    return {
      parent,
      children,
      steps: [
        Story.runningTurn(parent, "delegate three"),
        ...children.flatMap((child) => [
          Story.when(Thread.delegate(parent, `job ${child}`, { as: child })),
          Story.turnStarts(child),
        ]),
        Story.emit(Provider.turnCompleted(parent)),
      ],
    };
  };
  const deliveries = (projection: OrchestrationV2ThreadProjection) =>
    projection.subagents.map((task) => task.completionDelivery?.state);

  it.effect("wakes the parent once, when the last subagent is done", () => {
    const { parent, children, steps } = threeAtWork("held-once");
    const [a, b, c] = children;
    return Story.make({ name: "held-once" })(
      ...steps,
      ...finishes(a, "RESULT_A"),
      Story.runs(parent, ["completed", "queued:held"]),
      Story.advance("2 minutes"),
      ...finishes(b, "RESULT_B"),
      Story.advance("1 minute"),
      ...finishes(c, "RESULT_C"),
      Story.turnStarts(parent, /RESULT_A[\s\S]*RESULT_B[\s\S]*RESULT_C/),
      Story.emit(Provider.turnCompleted(parent)),
      Story.projection(parent, (projection) => {
        assert.deepEqual(deliveries(projection), ["delivered", "delivered", "delivered"]);
      }),
      Story.advance("10 minutes"),
    );
  });

  it.effect("starts 5 minutes after the first result, however many follow", () => {
    const { parent, children, steps } = threeAtWork("held-window");
    const [a, b, c] = children;
    return Story.make({ name: "held-window" })(
      ...steps,
      ...finishes(a, "RESULT_A"),
      Story.advance("4 minutes"),
      ...finishes(b, "RESULT_B"),
      Story.advance("59 seconds"),
      Story.runs(parent, ["completed", "queued:held"]),
      Story.advance("1 second"),
      Story.turnStarts(parent, /RESULT_A[\s\S]*RESULT_B/),
      Story.emit(Provider.turnCompleted(parent)),
      ...finishes(c, "RESULT_C"),
      Story.turnStarts(parent, /RESULT_C/),
      Story.emit(Provider.turnCompleted(parent)),
    );
  });

  it.effect("joins the last result of another turn's subagent", () => {
    const parent = Thread.ref("held-turns");
    const [first, second] = [Thread.ref("held-turns-first"), Thread.ref("held-turns-second")];
    return Story.make({ name: "held-turns" })(
      Story.runningTurn(parent, "one"),
      Story.when(Thread.delegate(parent, "first job", { as: first })),
      Story.turnStarts(first),
      Story.emit(Provider.turnCompleted(parent)),
      Story.when(Thread.send(parent, "two")),
      Story.turnStarts(parent, "two"),
      Story.when(Thread.delegate(parent, "second job", { as: second })),
      Story.turnStarts(second),
      Story.emit(Provider.turnCompleted(parent)),
      ...finishes(first, "RESULT_ONE"),
      Story.runs(parent, ["completed", "completed", "queued:held"]),
      Story.advance("1 minute"),
      ...finishes(second, "RESULT_TWO"),
      Story.turnStarts(parent, /RESULT_ONE[\s\S]*RESULT_TWO/),
      Story.emit(Provider.turnCompleted(parent)),
      Story.advance("10 minutes"),
    );
  });

  it.effect.each(["approval", "question", "stop"] as const)(
    "starts at once when the last working subagent waits for someone or is stopped: %s",
    (end) => {
      const { parent, children, steps } = threeAtWork(`held-${end}`);
      const [a, b, c] = children;
      return Story.make({ name: `held-${end}` })(
        ...steps,
        ...finishes(a, "RESULT_A"),
        ...finishes(b, "RESULT_B"),
        Story.advance("1 minute"),
        Story.runs(parent, ["completed", "queued:held"]),
        ...(end === "stop"
          ? [Story.when(Thread.interrupt(c)), Story.turnInterrupts(c)]
          : [
              Story.emit(
                end === "approval"
                  ? Provider.approvalRequest(c, { id: "ask" })
                  : Provider.userInputRequest(c, { id: "ask" }),
              ),
            ]),
        Story.turnStarts(parent, /RESULT_A[\s\S]*RESULT_B/),
        Story.emit(Provider.turnCompleted(parent)),
      );
    },
  );

  it.effect(
    "starts at once when one subagent waits for approval, though another still works",
    () => {
      const { parent, children, steps } = threeAtWork("held-one-blocked");
      const [a, b, c] = children;
      return Story.make({ name: "held-one-blocked" })(
        ...steps,
        ...finishes(a, "RESULT_A"),
        Story.runs(parent, ["completed", "queued:held"]),
        Story.emit(Provider.approvalRequest(b, { id: "ask" })),
        Story.turnStarts(parent, /RESULT_A/),
        Story.emit(Provider.turnCompleted(parent)),
        // While someone has to answer, nothing is held for the others either.
        ...finishes(c, "RESULT_C"),
        Story.turnStarts(parent, /RESULT_C/),
        Story.emit(Provider.turnCompleted(parent)),
      );
    },
  );

  it.effect("sends held results now without resuming a person's paused message", () => {
    const { parent, children, steps } = threeAtWork("held-send-now");
    const [a, b] = children;
    return Story.make({ name: "held-send-now" })(
      ...steps,
      Story.when(Thread.send(parent, "two")),
      Story.turnStarts(parent, "two"),
      Story.when(Thread.queue(parent, "PAUSED")),
      Story.emit(Provider.turnFailed(parent, { message: "broken" })),
      Story.runs(parent, ["completed", "failed", "queued:held"]),
      ...finishes(a, "RESULT_A"),
      ...finishes(b, "RESULT_B"),
      Story.runs(parent, ["completed", "failed", "queued:held", "queued:held"]),
      Story.when(Thread.startQueued(parent, 1)),
      Story.turnStarts(parent, /RESULT_A[\s\S]*RESULT_B/),
      Story.runs(parent, ["completed", "failed", "queued:held", "running"]),
      Story.emit(Provider.turnCompleted(parent)),
      Story.runs(parent, ["completed", "failed", "queued:held", "completed"]),
    );
  });

  it.effect("leaves a person's turn alone and follows it at once", () => {
    const { parent, children, steps } = threeAtWork("held-user");
    const [a, b] = children;
    return Story.make({ name: "held-user" })(
      ...steps,
      ...finishes(a, "RESULT_A"),
      ...finishes(b, "RESULT_B"),
      Story.when(Thread.send(parent, "USER")),
      Story.turnStarts(parent, "USER"),
      Story.emit(Provider.turnCompleted(parent)),
      Story.turnStarts(parent, /RESULT_A[\s\S]*RESULT_B/),
      Story.emit(Provider.turnCompleted(parent)),
    );
  });

  it.effect("goes out with another thread's message, in one prompt", () => {
    const { parent, children, steps } = threeAtWork("held-message");
    return Story.make({ name: "held-message" })(
      ...steps,
      ...finishes(children[0], "RESULT_A"),
      Story.when(Thread.later(parent, "LATER")),
      Story.advance("1 minute"),
      Story.when(Thread.send(parent, "FROM_LEAD", fromLead)),
      Story.turnStarts(parent, /RESULT_A[\s\S]*LATER[\s\S]*FROM_LEAD$/),
      Story.emit(Provider.turnCompleted(parent)),
      Story.advance("10 minutes"),
    );
  });

  it.effect("survives a restart with a held message and is delivered once at its time", () => {
    const { parent, children, steps } = threeAtWork("held-restart");
    const [a, b, c] = children;
    return Story.make({ name: "held-restart" })(
      ...steps,
      ...finishes(a, "RESULT_A"),
      Story.advance("1 minute"),
      Story.when(Thread.later(parent, "MESSAGE")),
      Story.reconcile("startup"),
      Story.turnStarts(b, /^Continue where you left off/),
      Story.turnStarts(c, /^Continue where you left off/),
      Story.runs(parent, ["completed", "queued:held", "queued:held"]),
      Story.advance("4 minutes"),
      Story.turnStarts(parent, /RESULT_A[\s\S]*MESSAGE$/),
      Story.emit(Provider.turnCompleted(parent)),
      Story.advance("10 minutes"),
      Story.projection(parent, (projection) => {
        assert.equal(deliveries(projection)[0], "delivered");
      }),
    );
  });

  it.effect("is not lost by settling, and leaves when the parent reads the result itself", () => {
    const { parent, children, steps } = threeAtWork("held-settle");
    return Story.make({ name: "held-settle" })(
      ...steps,
      ...finishes(children[0], "RESULT_A"),
      Story.when(Thread.settle(parent)),
      Story.rejected("OrchestratorDispatchError", /subagent's result waiting/),
      Story.runs(parent, ["completed", "queued:held"]),
      Story.when(Thread.acknowledgeDelegated(parent, children[0])),
      Story.runs(parent, ["completed", "cancelled:held"]),
      Story.advance("10 minutes"),
    );
  });

  it.effect("holds nothing when the setting is 0", () => {
    const { parent, children, steps } = threeAtWork("held-off");
    return Story.make({ name: "held-off", settings: { subagentResultHoldMinutes: 0 } })(
      ...steps,
      ...finishes(children[0], "RESULT_A"),
      Story.turnStarts(parent, /RESULT_A/),
      Story.emit(Provider.turnCompleted(parent)),
    );
  });

  it.effect("keeps a lead's own task open while the lead holds a result", () => {
    const top = Thread.ref("held-top");
    const { parent: lead, children } = threeAtWork("held-lead");
    const [a, b] = children;
    return Story.make({ name: "held-lead" })(
      Story.runningTurn(top, "one"),
      Story.when(Thread.delegate(top, "lead this", { as: lead })),
      Story.turnStarts(lead),
      Story.emit(Provider.turnCompleted(top)),
      ...[a, b].flatMap((child) => [
        Story.when(Thread.delegate(lead, "job", { as: child })),
        Story.turnStarts(child),
      ]),
      ...finishes(lead, "LEAD_WAITS"),
      ...finishes(a, "RESULT_A"),
      Story.runs(lead, ["completed", "queued:held"]),
      Story.runs(top, ["completed"]),
      ...finishes(b, "RESULT_B"),
      Story.turnStarts(lead, /RESULT_A[\s\S]*RESULT_B/),
      ...finishes(lead, "LEAD_DONE"),
      Story.turnStarts(top, /LEAD_DONE/),
      Story.emit(Provider.turnCompleted(top)),
    );
  });
});
