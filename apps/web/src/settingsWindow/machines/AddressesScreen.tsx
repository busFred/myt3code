import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { AddEnvironmentDialog } from "~/components/settings/AddEnvironmentDialog";
import { EnvironmentRoutesList } from "~/components/settings/EnvironmentRoutesList";
import { useEnvironments } from "~/state/environments";

import { Section } from "../ui/Section";
import { SubScreen } from "../ui/SubScreen";

export function AddressesScreen({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const { environments } = useEnvironments();
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const environment = environments.find((candidate) => candidate.environmentId === environmentId);
  if (environment === undefined) {
    return <SubScreen title={gt`Addresses`} help={<T>This machine is no longer in the list.</T>} />;
  }
  return (
    <SubScreen
      title={gt`Addresses`}
      parentTitle={environment.label}
      help={<T>Tried from top to bottom.</T>}
    >
      <Section>
        <EnvironmentRoutesList environment={environment} onAddRoute={() => setAdding(true)} />
      </Section>
      {adding ? (
        <AddEnvironmentDialog
          open
          routeTarget={environment}
          error={error}
          savedEnvironments={environments}
          onOpenChange={(open) => {
            if (open) return;
            setAdding(false);
            setError(null);
          }}
          onErrorChange={setError}
        />
      ) : null}
    </SubScreen>
  );
}
