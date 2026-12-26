import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT, Var } from "gt-react";
import type { ReactNode } from "react";

import { Spinner } from "~/components/ui/spinner";
import type { EnvironmentQueryView } from "~/state/query";

import { SelectControl } from "../ui/controls";
import { useAgentFilesMachine } from "./useAgentFilesMachine";

/** "Files on" with the machine, and what it shows once that machine can answer. */
export function MachineFiles({
  children,
}: {
  readonly children: (environmentId: EnvironmentId) => ReactNode;
}) {
  const gt = useGT();
  const { machines, machine, status, choose } = useAgentFilesMachine();
  if (machine === undefined) return null;
  return (
    <>
      <div className="mt-2.5 flex items-center gap-2 text-sm">
        <T>Files on</T>
        <SelectControl
          label={gt`Machine`}
          value={machine.environmentId}
          options={machines.map(({ environmentId, label }) => ({ value: environmentId, label }))}
          onChange={choose}
        />
      </div>
      {status === "ready" ? (
        children(machine.environmentId)
      ) : (
        <p className="mt-4 text-sm text-muted-foreground" role="status">
          {status === "connecting" ? (
            <T>
              Connecting to <Var>{machine.label}</Var>…
            </T>
          ) : status === "away" ? (
            <T>
              <Var>{machine.label}</Var> is not connected. Its files show when it is back.
            </T>
          ) : (
            <T>
              Update T3 Code on <Var>{machine.label}</Var> to see its files here.
            </T>
          )}
        </p>
      )}
    </>
  );
}

/** A read list, or why it can't be shown. */
export function Listed<A>({
  query,
  children,
}: {
  readonly query: EnvironmentQueryView<A>;
  readonly children: (data: A) => ReactNode;
}) {
  if (query.data !== null) return children(query.data);
  return query.error === null ? (
    <Spinner className="mx-auto mt-8 size-4" />
  ) : (
    <p role="alert" className="mt-4 text-sm text-destructive-foreground">
      {query.error}
    </p>
  );
}
