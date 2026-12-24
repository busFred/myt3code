import { T, useGT } from "gt-react";

import {
  updateClientSettings,
  useClientSettings,
  useClientSettingsHydrated,
} from "~/hooks/useSettings";
import { useEnvironments } from "~/state/environments";

import { SelectControl, SwitchControl } from "../ui/controls";
import { Row } from "../ui/Row";
import { Section } from "../ui/Section";
import { SubScreen } from "../ui/SubScreen";

/** A saved weight as the choice it stands for; other clients may have saved one in between. */
const shareOf = (weight = 50) =>
  weight === 0 ? "0" : weight < 50 ? "25" : weight === 50 ? "50" : "100";

export function ShareWorkScreen() {
  const gt = useGT();
  const { environments } = useEnvironments();
  const hydrated = useClientSettingsHydrated();
  const { on, weights } = useClientSettings((settings) => ({
    on: settings.loadBalancingEnabled,
    weights: settings.loadBalancingWeights,
  }));
  const options = [
    { value: "50", label: gt({ context: "share of new sessions" })`Normal` },
    { value: "100", label: gt({ context: "share of new sessions" })`More` },
    { value: "25", label: gt({ context: "share of new sessions" })`Less` },
    { value: "0", label: gt`Only when I pick it` },
  ];
  return (
    <SubScreen
      title={gt`Share the work`}
      help={<T>Sends new sessions to a machine that has room.</T>}
    >
      <Section>
        <Row
          name={<T>Do this automatically</T>}
          control={
            <SwitchControl
              checked={on}
              disabled={!hydrated}
              onChange={(loadBalancingEnabled) =>
                void updateClientSettings({ loadBalancingEnabled })
              }
            />
          }
        />
      </Section>
      <Section title={<T>How much each machine gets</T>}>
        {environments
          .filter((environment) => environment.entry.enabled)
          .map((environment) => (
            <Row
              key={environment.environmentId}
              name={environment.label}
              control={
                <SelectControl
                  value={shareOf(weights[environment.environmentId])}
                  options={options}
                  disabled={!hydrated || !on}
                  onChange={(share) =>
                    void updateClientSettings({
                      loadBalancingWeights: {
                        ...weights,
                        [environment.environmentId]: Number(share),
                      },
                    })
                  }
                />
              }
            />
          ))}
      </Section>
    </SubScreen>
  );
}
