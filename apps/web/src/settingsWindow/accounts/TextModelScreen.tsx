import {
  nextTextGeneratorId,
  TEXT_GENERATOR_PRESETS,
  textGeneratorDisplayName,
} from "@t3tools/client-runtime/text-generators";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { isSecretReference } from "@t3tools/contracts/settingsSecretValue";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { SecretReference } from "@t3tools/contracts/secretReference";
import { TextGeneratorConfig } from "@t3tools/contracts/settings";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { SecretSourceInput, useSecretSources } from "~/components/settings/SecretSourceInput";
import { TASKS, TextGenerationTaskPicker } from "~/components/settings/TextGeneratorsSettings";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { useUpdateEnvironmentSettings } from "~/hooks/useSettings";
import { ensureLocalApi } from "~/localApi";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useServerConfigs } from "~/state/entities";
import { serverEnvironment } from "~/state/server";
import { checkTextGeneratorConfig, rereadTextGeneratorModels } from "~/textGenerators";

import { useSettingsWindowLocation } from "../location";
import { ButtonControl, SelectControl, SwitchControl } from "../ui/controls";
import { Row } from "../ui/Row";
import { Section } from "../ui/Section";
import { SubScreen } from "../ui/SubScreen";
import { screenItem } from "./accountRef";
import { useAccountsOnMachine } from "./useAccount";

const decodeTextModel = Schema.decodeUnknownOption(TextGeneratorConfig);
const CUSTOM = TEXT_GENERATOR_PRESETS.find((preset) => preset.id === "custom")!;
type Service = (typeof TEXT_GENERATOR_PRESETS)[number]["id"];

/** Adds a text model, or shows a saved one with what it writes. */
export function TextModelScreen({
  environmentId,
  parts: [id],
}: {
  readonly environmentId: EnvironmentId;
  readonly parts: ReadonlyArray<string>;
}) {
  const gt = useGT();
  const { settings } = useAccountsOnMachine(environmentId);
  if (id === undefined) return <TextModelForm environmentId={environmentId} saved={null} />;
  const config = settings.textGenerators[id as ProviderInstanceId];
  return config === undefined ? (
    <SubScreen title={id}>
      <p className="mt-4 text-sm text-muted-foreground">
        {gt`This text model is no longer there.`}
      </p>
    </SubScreen>
  ) : (
    <TextModelForm environmentId={environmentId} saved={{ id: id as ProviderInstanceId, config }} />
  );
}

function TextModelForm({
  environmentId,
  saved,
}: {
  readonly environmentId: EnvironmentId;
  readonly saved: { readonly id: ProviderInstanceId; readonly config: TextGeneratorConfig } | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const { page, go, back } = useSettingsWindowLocation();
  const { settings, providers } = useAccountsOnMachine(environmentId);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const secretSources = useSecretSources(environmentId);
  // Servers from before `{ update }` take the plain entry.
  const acceptsUpdates =
    useServerConfigs().get(environmentId)?.environment.capabilities.textGeneratorUpdates === true;
  const [service, setService] = useState<Service>("custom");
  const [address, setAddress] = useState(saved?.config.baseUrl ?? "");
  const [name, setName] = useState(saved?.config.label ?? "");
  const savedKey = saved?.config.apiKey;
  const [key, setKey] = useState<string | SecretReference>(
    isSecretReference(savedKey) ? savedKey : "",
  );
  const [keyValid, setKeyValid] = useState(true);
  const [testing, setTesting] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const taskNames: Record<(typeof TASKS)[number]["key"], string> = {
    textGenerationModelSelection: gt`Session titles`,
    sourceControlWriterModelSelection: gt`Commits and pull requests`,
    speechPostProcessingModelSelection: gt`Tidying up dictation`,
  };
  const preset = TEXT_GENERATOR_PRESETS.find((candidate) => candidate.id === service) ?? CUSTOM;
  // A saved key arrives as a marker; sending the marker back keeps the key.
  const storedKey = typeof savedKey === "string" ? savedKey : "";
  const apiKey = typeof key === "string" ? key.trim() || storedKey : key;
  const asksAddress = saved !== null || service === "custom";
  const config = Option.getOrNull(
    decodeTextModel({
      kind: saved?.config.kind ?? preset.kind,
      ...(name.trim() ? { label: name.trim() } : {}),
      baseUrl: asksAddress ? address.trim() : preset.baseUrl,
      apiKey,
      enabled: saved?.config.enabled ?? true,
    }),
  );
  const canTest = keyValid && config !== null && !testing && (asksAddress || apiKey !== "");
  const entry = (next: TextGeneratorConfig) =>
    saved !== null && acceptsUpdates ? { update: next } : next;

  const testAndSave = async () => {
    if (!canTest || config === null) return;
    const id = saved?.id ?? nextTextGeneratorId(preset.id, settings, providers);
    setTesting(true);
    setProblem(null);
    const result = await checkTextGeneratorConfig(environmentId, id, config);
    setTesting(false);
    if ("error" in result) {
      setProblem(result.error);
      return;
    }
    // Someone else may have removed it during the test; saving would bring it back.
    const latest = appAtomRegistry.get(serverEnvironment.settingsValueAtom(environmentId));
    if (saved !== null && latest !== null && !Object.hasOwn(latest.textGenerators, id)) return;
    updateSettings(
      { textGenerators: { [id]: entry(config) } },
      {
        onSaved: () => {
          rereadTextGeneratorModels(environmentId, id);
          setKey("");
          if (saved === null) {
            go({ page, screens: [{ name: "text-model", item: screenItem(environmentId, id) }] });
          }
        },
      },
    );
  };

  const remove = async () => {
    if (saved === null) return;
    const confirmed = await ensureLocalApi().dialogs.confirm(
      gt`Remove ${{ name: textGeneratorDisplayName(saved.config, m) }}? Its key is deleted from this machine, and what it wrote is written by the standard model again.`,
      { variant: "destructive" },
    );
    if (!confirmed) return;
    updateSettings({ textGenerators: { [saved.id]: null } }, { onSaved: back });
  };

  return (
    <SubScreen
      title={saved ? textGeneratorDisplayName(saved.config, m) : gt`Add a text model`}
      help={gt`Writes titles, commit messages and other short texts without starting an agent.`}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void testAndSave();
        }}
      >
        <Section title={gt`Connection`}>
          {saved === null ? (
            <Row
              name={gt`Service`}
              control={
                <SelectControl
                  value={service}
                  options={[CUSTOM, ...TEXT_GENERATOR_PRESETS.filter((p) => p !== CUSTOM)].map(
                    (option) => ({
                      value: option.id,
                      label: option === CUSTOM ? gt`Custom address` : option.label,
                    }),
                  )}
                  onChange={(next) => {
                    setService(next);
                    setProblem(null);
                  }}
                />
              }
            />
          ) : null}
          {asksAddress ? (
            <Row
              name={gt`Address`}
              control={
                <Input
                  size="sm"
                  spellCheck={false}
                  aria-label={gt`Address`}
                  placeholder="http://localhost:11434/v1"
                  value={address}
                  onChange={(event) => {
                    setAddress(event.currentTarget.value);
                    setProblem(null);
                  }}
                />
              }
            />
          ) : null}
          <Row
            name={gt`Key`}
            help={asksAddress ? gt`Only if the service needs one.` : undefined}
            control={
              <SecretSourceInput
                size="sm"
                aria-label={gt`Key`}
                value={key}
                configured={storedKey !== ""}
                sources={secretSources}
                environmentId={environmentId}
                onChange={(event) => {
                  setKey(event.currentTarget.value);
                  setProblem(null);
                }}
                onSecretChange={(secret) => setKey(secret ?? "")}
                onValidityChange={setKeyValid}
              />
            }
          />
          <Row
            name={gt`Name`}
            control={
              <Input
                size="sm"
                dir="auto"
                aria-label={gt`Name`}
                placeholder={config ? textGeneratorDisplayName(config, m) : gt`My local model`}
                value={name}
                onChange={(event) => setName(event.currentTarget.value)}
              />
            }
          />
        </Section>
        {problem ? (
          <p role="alert" className="mt-2 text-sm text-destructive-foreground">
            {problem}
          </p>
        ) : null}
        <div className="mt-3 flex gap-2">
          <Button type="submit" size="sm" disabled={!canTest}>
            {testing ? gt`Testing` : saved ? gt`Test and save` : gt`Test and add`}
          </Button>
          {saved === null ? (
            <Button size="sm" variant="outline" onClick={back}>
              <T>Cancel</T>
            </Button>
          ) : null}
        </div>
      </form>
      {saved ? (
        <>
          <Section title={gt`Use it for`}>
            {/* One grid, so the pickers and Test buttons line up. */}
            <div className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-2 gap-y-3 py-2.5">
              {TASKS.map((task) => (
                <TextGenerationTaskPicker
                  key={task.key}
                  environmentId={environmentId}
                  providers={providers}
                  settingKey={task.key}
                  label={taskNames[task.key]}
                />
              ))}
            </div>
          </Section>
          <Section title={gt`Use it`}>
            <Row
              name={gt`Use it in T3 Code`}
              control={
                <SwitchControl
                  checked={saved.config.enabled}
                  onChange={(enabled) =>
                    updateSettings({
                      textGenerators: { [saved.id]: entry({ ...saved.config, enabled }) },
                    })
                  }
                />
              }
            />
            <Row
              name={gt`Remove`}
              control={
                <ButtonControl variant="destructive-outline" onClick={() => void remove()}>
                  <T>Remove</T>
                </ButtonControl>
              }
            />
          </Section>
        </>
      ) : null}
    </SubScreen>
  );
}
