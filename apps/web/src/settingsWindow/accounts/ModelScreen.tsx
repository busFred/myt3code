import type { EnvironmentId, ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts";
import { type CustomModelDefinition, normalizeCustomModelSlug } from "@t3tools/shared/model";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { CustomModelEditor } from "~/components/settings/CustomModelEditor";
import {
  definitionFromDraft,
  DESCRIPTOR_PRESETS_BY_KIND,
  descriptorFromPreset,
  resolveDescriptorPreset,
} from "~/components/settings/customModelEditor.logic";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { MAX_CUSTOM_MODEL_LENGTH } from "~/modelSelection";

import { useSettingsWindowLocation } from "../location";
import { SelectControl } from "../ui/controls";
import { Row } from "../ui/Row";
import { SubScreen } from "../ui/SubScreen";
import { accountName } from "./AccountIcon";
import type { AccountRow } from "./accountRows";
import { useAccount } from "./useAccount";
import { useModelLists } from "./useModelLists";

const LOW_TO_HIGH = new Set(["low", "medium", "high"]);

/** Adds a model by name, or edits one that was added. */
export function ModelScreen({
  environmentId,
  parts: [id = "", scope = "", slug],
}: {
  readonly environmentId: EnvironmentId;
  readonly parts: ReadonlyArray<string>;
}) {
  const { account } = useAccount(environmentId, id as ProviderInstanceId);
  if (account === undefined) return <SubScreen title={id} />;
  return (
    <ModelForm
      account={account}
      scope={scope === "" ? null : (scope as EnvironmentId)}
      slug={slug}
    />
  );
}

function ModelForm({
  account,
  scope,
  slug,
}: {
  readonly account: AccountRow;
  readonly scope: EnvironmentId | null;
  readonly slug: string | undefined;
}) {
  const gt = useGT();
  const { back } = useSettingsWindowLocation();
  const { instanceId, driver } = account;
  const lists = useModelLists(instanceId, driver);
  const parentTitle = accountName(account);
  if (slug === undefined)
    return <NewModel driver={driver} lists={lists} scope={scope} parentTitle={parentTitle} />;
  const machine =
    lists.machines.find((candidate) => candidate.environmentId === scope) ??
    lists.machines.find((candidate) => candidate.models.some((model) => model.slug === slug));
  const model = machine?.models.find((candidate) => candidate.isCustom && candidate.slug === slug);
  return (
    <SubScreen title={slug} parentTitle={parentTitle}>
      {model ? (
        <div className="mt-3">
          <CustomModelEditor
            instanceId={instanceId}
            driverKind={driver}
            entry={{ slug: model.slug, name: model.name, capabilities: model.capabilities }}
            builtInModels={(machine?.models ?? []).filter((candidate) => !candidate.isCustom)}
            onDraftChange={() => {}}
            onCancel={back}
            onSave={(next) =>
              void lists.saveCustomModel(scope, next).then((saved) => {
                if (saved) back();
              })
            }
          />
        </div>
      ) : (
        <p className="mt-4 text-sm text-muted-foreground">{gt`This model is no longer there.`}</p>
      )}
    </SubScreen>
  );
}

function NewModel({
  driver,
  lists,
  scope,
  parentTitle,
}: {
  readonly driver: ProviderDriverKind;
  readonly lists: ReturnType<typeof useModelLists>;
  readonly scope: EnvironmentId | null;
  readonly parentTitle: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const { back } = useSettingsWindowLocation();
  const [name, setName] = useState("");
  const [shownName, setShownName] = useState("");
  const [levels, setLevels] = useState<"none" | "low-to-high">("none");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reasoning = DESCRIPTOR_PRESETS_BY_KIND[driver]?.find((preset) =>
    preset.choices?.some((choice) => choice.id === "high"),
  );

  const add = async () => {
    const slug = normalizeCustomModelSlug(name);
    if (slug === null) return setError(gt`Enter the model's name.`);
    if (slug.length > MAX_CUSTOM_MODEL_LENGTH) {
      return setError(
        gt`The name can have at most ${{ count: MAX_CUSTOM_MODEL_LENGTH }} characters.`,
      );
    }
    const reached =
      scope === null
        ? lists.machines
        : lists.machines.filter((machine) => machine.environmentId === scope);
    if (reached.every((machine) => machine.models.some((model) => model.slug === slug))) {
      return setError(gt`This model is already there.`);
    }
    const descriptor =
      levels === "low-to-high" && reasoning
        ? descriptorFromPreset(resolveDescriptorPreset(reasoning, m))
        : null;
    const model: CustomModelDefinition = definitionFromDraft({
      slug,
      name: shownName,
      descriptors: descriptor
        ? [{ ...descriptor, choices: descriptor.choices.filter(({ id }) => LOW_TO_HIGH.has(id)) }]
        : [],
    });
    setSaving(true);
    const saved = await lists.addCustomModel(scope, model);
    setSaving(false);
    if (saved) back();
  };

  return (
    <SubScreen title={gt`Add a model`} parentTitle={parentTitle}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void add();
        }}
      >
        <Row
          name={gt`Model name`}
          help={gt`Exactly as the provider writes it.`}
          control={
            <Input
              size="sm"
              autoFocus
              spellCheck={false}
              aria-label={gt`Model name`}
              aria-invalid={error !== null}
              value={name}
              onChange={(event) => {
                setName(event.currentTarget.value);
                setError(null);
              }}
            />
          }
          note={
            error ? (
              <span role="alert" className="text-destructive-foreground">
                {error}
              </span>
            ) : undefined
          }
        />
        <Row
          name={gt`Name in the picker`}
          control={
            <Input
              size="sm"
              dir="auto"
              spellCheck={false}
              aria-label={gt`Name in the picker`}
              placeholder={name}
              value={shownName}
              onChange={(event) => setShownName(event.currentTarget.value)}
            />
          }
        />
        {reasoning ? (
          <Row
            name={gt`Reasoning levels`}
            control={
              <SelectControl
                value={levels}
                options={[
                  { value: "none", label: gt`None` },
                  { value: "low-to-high", label: gt`Low to high` },
                ]}
                onChange={setLevels}
              />
            }
          />
        ) : null}
        <div className="mt-3 flex gap-2">
          <Button type="submit" size="sm" disabled={saving}>
            <T>Add</T>
          </Button>
          <Button size="sm" variant="outline" onClick={back}>
            <T>Cancel</T>
          </Button>
        </div>
      </form>
    </SubScreen>
  );
}
