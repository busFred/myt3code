import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Textarea } from "~/components/ui/textarea";

import { useSettingsWindowLocation } from "../location";
import { Row } from "../ui/Row";
import { SubScreen } from "../ui/SubScreen";
import { useNewAccount } from "./useNewAccount";

export function OwnCommandScreen({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const { back } = useSettingsWindowLocation();
  const { canAdd, saving, add } = useNewAccount(environmentId);
  const [name, setName] = useState("");
  const [program, setProgram] = useState("");
  const [options, setOptions] = useState("");
  const commandPath = program.trim();
  return (
    <SubScreen
      title={gt`My own command`}
      parentTitle={gt`Add an account or agent`}
      help={gt`For a program that speaks ACP, the common language of coding agents.`}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (commandPath === "") return;
          void add(ProviderDriverKind.make("acpRegistry"), {
            displayName: name.trim() || commandPath,
            config: {
              source: "local",
              commandPath,
              commandArgs: options.split("\n").filter((option) => option.trim() !== ""),
            },
          });
        }}
      >
        <Row
          name={gt`Name`}
          control={
            <Input
              size="sm"
              dir="auto"
              autoFocus
              spellCheck={false}
              aria-label={gt`Name`}
              placeholder={commandPath}
              value={name}
              onChange={(event) => setName(event.currentTarget.value)}
            />
          }
        />
        <Row
          name={gt`Program`}
          help={gt`Name or path on this machine.`}
          control={
            <Input
              size="sm"
              spellCheck={false}
              aria-label={gt`Program`}
              value={program}
              onChange={(event) => setProgram(event.currentTarget.value)}
            />
          }
        />
        <Row
          name={gt`Options`}
          help={gt`One per line.`}
          wide
          control={
            <Textarea
              className="w-full"
              rows={3}
              spellCheck={false}
              aria-label={gt`Options`}
              value={options}
              onChange={(event) => setOptions(event.currentTarget.value)}
            />
          }
        />
        <div className="mt-3 flex gap-2">
          <Button type="submit" size="sm" disabled={!canAdd || saving || commandPath === ""}>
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
