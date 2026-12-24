import { resolveWorktreeCleanup } from "@t3tools/shared/projectSettings";
import { T, useGT } from "gt-react";

import { useScopedSettings } from "~/components/settings/useScopedSettings";
import { WorktreesDirectoryRow } from "~/components/settings/StorageSettings";

import { EverywhereControl, EverywhereRow } from "../everywhere/EverywhereRow";
import {
  BRANCH_INSTRUCTIONS,
  BRANCH_PREFIX,
  WORKTREE_RULE_BINDINGS,
} from "../everywhere/rowBindings";
import { useSettingsWindowLocation } from "../location";
import { OneMachine } from "../machineScope";
import { PanelRows } from "../PanelRows";
import { ButtonControl } from "../ui/controls";
import { Page } from "../ui/Page";
import { Row } from "../ui/Row";
import { Section } from "../ui/Section";
import { SubScreen } from "../ui/SubScreen";

export default function GitWorktrees() {
  const gt = useGT();
  const { screen, openScreen } = useSettingsWindowLocation();
  const settings = useScopedSettings();
  if (screen?.name === "rules") return <MoreRulesScreen />;
  const cleansUp = resolveWorktreeCleanup(settings, null).worktreeAfterDays !== null;
  return (
    <Page id="git-worktrees">
      <OneMachine>
        {(picker) => (
          <Section title={gt`Where they go`} action={picker} ofOneMachine={picker !== null}>
            <PanelRows ids={["storage-worktrees-location"]}>
              <WorktreesDirectoryRow />
            </PanelRows>
          </Section>
        )}
      </OneMachine>
      <Section id="worktrees-new">
        <EverywhereRow id="worktree-branch-naming" />
        {settings.branchNamingMode === "static" ? (
          <Row
            name={gt`Prefix`}
            help={gt`For example t3 gives t3/add-search.`}
            indent
            binding={BRANCH_PREFIX}
            control={<EverywhereControl binding={BRANCH_PREFIX} />}
          />
        ) : null}
        {settings.branchNamingMode === "custom" ? (
          <Row
            name={gt`How to name them`}
            help={gt`The model gives the whole name.`}
            indent
            wide
            binding={BRANCH_INSTRUCTIONS}
            control={<EverywhereControl binding={BRANCH_INSTRUCTIONS} />}
          />
        ) : null}
        <EverywhereRow id="worktree-submodules" />
        <EverywhereRow id="worktree-fast-checkout" />
      </Section>
      <Section id="worktrees-cleanup">
        <EverywhereRow id="storage-worktrees" />
        {cleansUp ? <EverywhereRow id="storage-worktree-keep-when" /> : null}
        <Row
          name={gt`More rules`}
          help={gt`After settling, merging or deleting a session.`}
          control={
            <ButtonControl onClick={() => openScreen("rules")}>
              <T context="verb, opens an editor">Edit</T>
            </ButtonControl>
          }
        />
      </Section>
    </Page>
  );
}

function MoreRulesScreen() {
  const gt = useGT();
  const rows = [
    { name: gt`Delete them after settling`, binding: WORKTREE_RULE_BINDINGS.settled },
    { name: gt`When the pull request merges`, binding: WORKTREE_RULE_BINDINGS.merged },
    { name: gt`When you delete the session`, binding: WORKTREE_RULE_BINDINGS.deleted },
    { name: gt`When nothing changed in them`, binding: WORKTREE_RULE_BINDINGS.unchanged },
  ];
  return (
    <SubScreen
      title={gt`Cleanup rules`}
      help={gt`A worktree with work in it stays, as set under "Keep them if they have".`}
    >
      <Section>
        <EverywhereRow id="storage-worktree-keep-when" />
        {rows.map(({ name, binding }) => (
          <Row
            key={name}
            name={name}
            binding={binding}
            control={<EverywhereControl binding={binding} />}
          />
        ))}
      </Section>
    </SubScreen>
  );
}
