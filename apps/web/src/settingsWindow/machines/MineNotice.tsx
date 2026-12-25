import { useAtomValue } from "@effect/atom-react";

import { useNewMachinesText } from "./MachineListSection";
import { mineQuestionAtom, type NamedMachine } from "./otherMachines";
import { SettingsStayHere, WhoseMachines } from "./WhoseMachines";

/** On top of every settings page while the user has not said which machines are theirs. */
export function MineNotice() {
  const question = useAtomValue(mineQuestionAtom);
  if (question === null) return null;
  return question === "first" ? (
    <SettingsStayHere className="mb-4" />
  ) : (
    <NewMachines machines={question} />
  );
}

function NewMachines({ machines }: { readonly machines: ReadonlyArray<NamedMachine> }) {
  const { title, help } = useNewMachinesText(machines);
  return (
    <WhoseMachines title={title} className="mb-4">
      {help}
    </WhoseMachines>
  );
}
