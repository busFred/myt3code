import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";
import { useEffect } from "react";

import { isOwnMachine } from "~/state/ownMachines";
import { environmentPresentations } from "~/state/presentation";

import { isOpen, openSendsStore } from "./openSends";
import { finishSends, reachOf } from "./sendRunner";

/** The machines an open send can go on with now, and which sends are open. */
const goesOnAtom = Atom.make((get) =>
  get(openSendsStore.atom)
    .filter(isOpen)
    .flatMap((send) =>
      (send.phase === "sending"
        ? [send.source]
        : send.machines
            .filter(({ state }) => state === "waiting")
            .map(({ environmentId }) => environmentId)
      )
        .filter(
          (id) =>
            reachOf(get(environmentPresentations.presentationsAtom).get(id)) === "ready" &&
            isOwnMachine(id, get),
        )
        .map((id) => `${send.marketplace}:${send.phase}:${id}`),
    )
    .join("\n"),
).pipe(Atom.withLabel("skill-sends:goes-on"));

/** A machine that is on but could not finish, such as one with a file in use, is asked again. */
const RETRY_MS = 60_000;

/** Brings what the user sent to machines that were off. The two windows take turns. */
export function SendCoordinator() {
  const goesOn = useAtomValue(goesOnAtom);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- machines connect on their own, and a send may start in the settings window
  useEffect(() => {
    if (goesOn === "") return;
    void finishSends();
    const timer = setInterval(() => void finishSends(), RETRY_MS);
    return () => clearInterval(timer);
  }, [goesOn]);
  return null;
}
