import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { AddManagedCodexAccountDialog } from "~/components/settings/CodexSetupSection";
import { MultipleAccountsNote } from "~/components/settings/MultipleAccountsNote";
import { ProviderAccentColorPicker } from "~/components/settings/ProviderAccentColorPicker";
import { providerClients } from "~/components/settings/providerDriverMeta";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { normalizeProviderAccentColor } from "~/providerInstances";

import { useSettingsWindowLocation } from "../location";
import { SelectControl } from "../ui/controls";
import { Row } from "../ui/Row";
import { SubScreen } from "../ui/SubScreen";
import { freeName, ownFolderProblem, suggestedFolder } from "./accountFolders";
import { accountName } from "./AccountIcon";
import { useAccountsOnMachine } from "./useAccount";
import { useNewAccount } from "./useNewAccount";

/** The config key of the folder that keeps an agent's accounts apart. */
const FOLDER_KEYS: Partial<Record<string, "homePath" | "shadowHomePath">> = {
  claudeAgent: "homePath",
  codex: "shadowHomePath",
};

export function NewAccountScreen({
  environmentId,
  parts: [agent = ""],
}: {
  readonly environmentId: EnvironmentId;
  readonly parts: ReadonlyArray<string>;
}) {
  const gt = useGT();
  const driver = ProviderDriverKind.make(agent);
  const { back } = useSettingsWindowLocation();
  const { accounts } = useAccountsOnMachine(environmentId);
  const { canAdd, saving, add, open, machineLabel } = useNewAccount(environmentId);
  const label = providerClients.get(driver)?.label ?? agent;
  const sameAgent = accounts.filter((account) => account.driver === driver);
  // A first account uses the agent's usual folder; only a second one needs its own.
  const folderKey =
    sameAgent.length > 0 || driver === "claudeAgent" || driver === "codex"
      ? FOLDER_KEYS[driver]
      : undefined;
  const [name, setName] = useState(() =>
    freeName(sameAgent.length > 0 ? gt`Work` : label, sameAgent.map(accountName)),
  );
  const [accentColor, setAccentColor] = useState("");
  const [typedFolder, setTypedFolder] = useState<string | null>(null);
  const [signInWith, setSignInWith] = useState<"chatgpt" | "command">("chatgpt");
  const [connectingChatGpt, setConnectingChatGpt] = useState(false);
  const usesChatGpt = driver === "codex" && signInWith === "chatgpt";
  const folder = typedFolder ?? suggestedFolder(driver, name);
  const problem =
    folderKey === undefined || usesChatGpt
      ? null
      : ownFolderProblem(driver, folderKey, folder, accounts);

  const submit = () => {
    if (usesChatGpt) return setConnectingChatGpt(true);
    if (problem !== null || name.trim() === "") return;
    const color = normalizeProviderAccentColor(accentColor);
    const config = {
      ...(folderKey === undefined ? {} : { [folderKey]: folder.trim() }),
      ...(driver === "codex" ? { setupMode: "existing" } : {}),
    };
    void add(driver, {
      displayName: name.trim(),
      ...(color ? { accentColor: color } : {}),
      ...(Object.keys(config).length > 0 ? { config } : {}),
    });
  };

  return (
    <SubScreen
      title={gt`Add ${{ agent: label }}`}
      parentTitle={gt`Add an account or agent`}
      help={
        sameAgent.length > 0
          ? gt`Uses its own sign-in, next to the one you have on ${{ machine: machineLabel }}.`
          : gt`On ${{ machine: machineLabel }}`
      }
    >
      <form
        className="mt-3"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        {driver === "codex" ? (
          <Row
            name={gt`Sign in with`}
            control={
              <SelectControl
                value={signInWith}
                options={[
                  { value: "chatgpt", label: gt`ChatGPT account` },
                  { value: "command", label: gt`The Codex command's own sign-in` },
                ]}
                onChange={setSignInWith}
              />
            }
          />
        ) : null}
        {usesChatGpt ? null : (
          <>
            <Row
              name={gt`Name`}
              help={gt`Shown in the model picker.`}
              control={
                <Input
                  size="sm"
                  dir="auto"
                  autoFocus
                  spellCheck={false}
                  aria-label={gt`Name`}
                  value={name}
                  onChange={(event) => setName(event.currentTarget.value)}
                />
              }
            />
            <Row
              name={gt`Color`}
              control={
                <ProviderAccentColorPicker
                  layout="inline"
                  displayName={name}
                  value={accentColor}
                  onCommit={setAccentColor}
                />
              }
            />
            {folderKey === undefined ? null : (
              <Row
                name={driver === "codex" ? gt`Separate sign-in folder` : gt`Settings folder`}
                help={gt`Must differ from the first account.`}
                control={
                  <Input
                    size="sm"
                    spellCheck={false}
                    aria-label={gt`Settings folder`}
                    aria-invalid={problem !== null}
                    value={folder}
                    onChange={(event) => setTypedFolder(event.currentTarget.value)}
                  />
                }
                note={
                  problem === null ? undefined : (
                    <span role="alert" className="text-destructive-foreground">
                      {problem === "empty"
                        ? gt`Enter a folder.`
                        : gt`${{ account: problem.usedBy }} already uses this folder.`}
                    </span>
                  )
                }
              />
            )}
          </>
        )}
        <div className="mt-3">
          <MultipleAccountsNote environmentId={environmentId} driver={driver} />
        </div>
        <div className="mt-3 flex gap-2">
          <Button
            type="submit"
            size="sm"
            disabled={
              !canAdd || saving || (!usesChatGpt && (problem !== null || name.trim() === ""))
            }
          >
            <T>Continue to sign-in</T>
          </Button>
          <Button size="sm" variant="outline" onClick={back}>
            <T>Cancel</T>
          </Button>
        </div>
      </form>
      {connectingChatGpt ? (
        <AddManagedCodexAccountDialog
          environmentId={environmentId}
          onClose={() => setConnectingChatGpt(false)}
          onAccountCreated={open}
        />
      ) : null}
    </SubScreen>
  );
}
