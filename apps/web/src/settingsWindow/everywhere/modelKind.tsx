import {
  isProviderCheckoutInvestigationCapable,
  type ServerProvider,
} from "@t3tools/contracts/server";
import { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { UnifiedSettings } from "@t3tools/contracts/settings";
import { createModelSelection, pickModelSelection } from "@t3tools/shared/model";
import * as Schema from "effect/Schema";
import type { Msg } from "gt-react";

import { ProviderModelPicker } from "~/components/chat/ProviderModelPicker";
import { TraitsPicker } from "~/components/chat/TraitsPicker";
import { SETTINGS_PICKER_TRIGGER_CLASSNAME } from "~/components/settings/settingsLayout";
import { useSettingsScope } from "~/components/settings/SettingsScopeContext";
import { useScopedModelDisabledReason } from "~/components/settings/useScopedModelAvailability";
import { useScopedSettings } from "~/components/settings/useScopedSettings";
import {
  getCustomModelOptionsByInstance,
  getTextGenerationModelOptionsByInstance,
  resolveAppModelSelectionState,
  selectsPlanAgent,
} from "~/modelSelection";
import { providerInstanceEntriesFor } from "~/providerInstances";
import { readEnvironmentSettings } from "~/hooks/useSettings";
import {
  readEnvironmentProviders,
  readEnvironments,
  useEnvironmentProvidersIgnoringCheckedAt,
} from "~/state/environments";
import { EMPTY_SERVER_PROVIDERS } from "~/state/server";
import { useTextGenerationTargets } from "~/textGenerators";

import type { SettingChoice, SettingKind } from "./settingKinds";

/** "agent" runs sessions, "text" writes titles and messages, "guide" reads a checkout. */
type ModelUse = "agent" | "text" | "guide";

type Json = Schema.Json;
const isModelSelection = Schema.is(ModelSelection);

function providersFor(use: ModelUse, providers: ReadonlyArray<ServerProvider>) {
  if (use === "agent") return providers;
  const writers = providers.filter((provider) => provider.supportsTextGeneration !== false);
  return use === "guide" ? writers.filter(isProviderCheckoutInvestigationCapable) : writers;
}

/** What a model must be able to do is the same for every setting of its use. */
const MODEL_SETTING = {
  agent: "defaultModelSelection",
  text: "textGenerationModelSelection",
  guide: "reviewGuideModelSelection",
} as const satisfies Record<ModelUse, string>;

function ModelControl({
  use,
  value,
  onChange,
  disabled,
}: {
  readonly use: ModelUse;
  readonly value: ModelSelection;
  readonly onChange: (value: ModelSelection) => void;
  readonly disabled: boolean;
}) {
  const { target } = useSettingsScope();
  const settings = useScopedSettings();
  const byEnvironment = useEnvironmentProvidersIgnoringCheckedAt();
  const environmentId = target?.environmentId ?? null;
  const providers = providersFor(
    use,
    (environmentId === null ? undefined : byEnvironment.get(environmentId)) ??
      EMPTY_SERVER_PROVIDERS,
  );
  const writers = useTextGenerationTargets({
    environmentId,
    settings,
    providers,
    projectId: null,
    selections: [value],
  });
  const entries =
    use === "text" ? writers.entries : providerInstanceEntriesFor(providers, settings, null);
  const optionsOf =
    use === "agent" ? getCustomModelOptionsByInstance : getTextGenerationModelOptionsByInstance;
  const disabledReason = useScopedModelDisabledReason(MODEL_SETTING[use], settings, entries);
  const entry = entries.find((candidate) => candidate.instanceId === value.instanceId);
  return (
    <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5">
      <ProviderModelPicker
        environmentId={environmentId}
        activeInstanceId={value.instanceId}
        model={value.model}
        lockedProvider={null}
        disabled={disabled}
        instanceEntries={entries}
        modelOptionsByInstance={optionsOf(
          settings,
          use === "text" ? writers.providers : providers,
          value.instanceId,
          value.model,
        )}
        triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
        getModelDisabledReason={disabledReason}
        onInstanceModelChange={(instanceId, model) => {
          if (disabledReason(instanceId, model) !== null) return;
          onChange(pickModelSelection(value, instanceId, model));
        }}
      />
      {entry ? (
        <TraitsPicker
          provider={entry.driverKind}
          models={entry.models}
          model={value.model}
          modelOptions={value.options ?? []}
          allowPromptInjectedEffort={false}
          includePlanAgent={use !== "agent" && selectsPlanAgent(value.options)}
          triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
          onModelOptionsChange={(options) =>
            onChange(createModelSelection(value.instanceId, value.model, options))
          }
        />
      ) : null}
    </div>
  );
}

/** A connected machine's own choice of a model, to start from. */
function firstModel(use: ModelUse): Json | null {
  for (const { environmentId, connection } of readEnvironments()) {
    if (connection.phase !== "connected") continue;
    const providers = providersFor(use, readEnvironmentProviders(environmentId) ?? []);
    if (!providers.some(({ enabled }) => enabled)) continue;
    const settings: UnifiedSettings = readEnvironmentSettings(environmentId);
    return resolveAppModelSelectionState(settings, providers) as unknown as Json;
  }
  return null;
}

function modelName(value: Json): string {
  if (!isModelSelection(value)) return "";
  for (const { environmentId } of readEnvironments()) {
    const model = readEnvironmentProviders(environmentId)
      ?.find(({ instanceId }) => instanceId === value.instanceId)
      ?.models.find(({ slug }) => slug === value.model);
    if (model) return model.name;
  }
  return value.model;
}

/** `none` names the choice of no model of its own, where the setting has one. */
export function modelKind(use: ModelUse, none?: string | Msg): SettingKind {
  const options: readonly SettingChoice[] =
    none === undefined ? [] : [{ value: null, label: none }];
  return {
    kind: "own",
    options,
    start: () => firstModel(use),
    text: modelName,
    control: ({ value, onChange, disabled }) =>
      isModelSelection(value) ? (
        <ModelControl
          use={use}
          value={value}
          onChange={(next) => onChange(next as unknown as Json)}
          disabled={disabled}
        />
      ) : null,
  };
}
