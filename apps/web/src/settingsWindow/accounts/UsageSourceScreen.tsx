import { usageSourceId } from "@t3tools/client-runtime/usage-sources";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SecretReference } from "@t3tools/contracts/secretReference";
import { parseUrl } from "@t3tools/shared/url";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { SecretSourceInput, useSecretSources } from "~/components/settings/SecretSourceInput";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "~/hooks/useSettings";

import { useSettingsWindowLocation } from "../location";
import { SelectControl } from "../ui/controls";
import { Row } from "../ui/Row";
import { SubScreen } from "../ui/SubScreen";

export function UsageSourceScreen({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const { back } = useSettingsWindowLocation();
  const sources = useEnvironmentSettings(environmentId, (settings) => settings.usageLimitSources);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const secretSources = useSecretSources(environmentId);
  const [kind, setKind] = useState<"cliproxy" | "http">("cliproxy");
  const [address, setAddress] = useState("");
  const [name, setName] = useState("");
  const [key, setKey] = useState<string | SecretReference>("");
  const [keyValid, setKeyValid] = useState(true);
  const url = address.trim();
  const endpoint = parseUrl(url);
  const managementKey = typeof key === "string" ? key.trim() : key;
  const canAdd =
    keyValid &&
    endpoint !== null &&
    /^https?:$/.test(endpoint.protocol) &&
    !endpoint.username &&
    !endpoint.password &&
    (kind === "http" || managementKey !== "");
  const add = () => {
    if (!canAdd) return;
    updateSettings(
      {
        usageLimitSources: {
          [usageSourceId(url, sources, kind)]: {
            kind,
            ...(name.trim() ? { label: name.trim() } : {}),
            url,
            managementKey,
            enabled: true,
          },
        },
      },
      { onSaved: back },
    );
  };
  return (
    <SubScreen
      title={gt`Add a usage source`}
      help={gt`Shows limits that come from somewhere else.`}
    >
      <form
        className="mt-3"
        onSubmit={(event) => {
          event.preventDefault();
          add();
        }}
      >
        <Row
          name={gt`Kind`}
          control={
            <SelectControl
              value={kind}
              options={[
                { value: "cliproxy", label: gt`CLIProxyAPI hub` },
                { value: "http", label: gt`Web address` },
              ]}
              onChange={setKind}
            />
          }
        />
        <Row
          name={gt`Address`}
          control={
            <Input
              size="sm"
              autoFocus
              spellCheck={false}
              aria-label={gt`Address`}
              placeholder="https://"
              value={address}
              onChange={(event) => setAddress(event.currentTarget.value)}
            />
          }
        />
        <Row
          name={gt`Key`}
          help={
            kind === "http"
              ? gt`Only if the address needs one. Stored on the machine and never shown again.`
              : gt`The hub's management key. Stored on the machine and never shown again.`
          }
          control={
            <SecretSourceInput
              size="sm"
              aria-label={gt`Key`}
              value={key}
              sources={secretSources}
              environmentId={environmentId}
              onChange={(event) => setKey(event.currentTarget.value)}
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
              placeholder={endpoint?.host ?? ""}
              value={name}
              onChange={(event) => setName(event.currentTarget.value)}
            />
          }
        />
        <div className="mt-3 flex gap-2">
          <Button type="submit" size="sm" disabled={!canAdd}>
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
