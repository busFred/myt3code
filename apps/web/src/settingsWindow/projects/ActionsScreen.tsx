import { T, useGT } from "gt-react";

import { shortcutLabelForCommand } from "~/keybindings";
import { commandForProjectScript } from "~/projectScripts";
import {
  ProjectActionsSettings,
  type ProjectActionsView,
} from "~/components/settings/ProjectActionsSettings";
import { useSettingsScope } from "~/components/settings/SettingsScopeContext";

import { ScreenPlace } from "../everywhere/screenKind";
import { AddButton } from "../ui/AddButton";
import { ButtonControl } from "../ui/controls";
import { Row } from "../ui/Row";
import { SubScreen } from "../ui/SubScreen";

/** The actions of every project, or with `item` those one project or machine has of its own. */
export function ActionsScreen({ item }: { readonly item: string | undefined }) {
  return (
    <ScreenPlace item={item}>
      <ProjectActionsSettings View={Actions} />
    </ScreenPlace>
  );
}

function Actions({
  scripts,
  keybindings,
  disabled,
  fileInvalid,
  importMenu,
  onAdd,
  onEdit,
}: ProjectActionsView) {
  const gt = useGT();
  const { scope } = useSettingsScope();
  const ofProject = scope.kind === "project" ? scope.group.displayName : undefined;
  return (
    <SubScreen
      title={gt`Project actions`}
      parentTitle={ofProject}
      help={
        ofProject !== undefined
          ? gt`Commands you can start with one click in ${{ project: ofProject }}.`
          : scope.kind === "all"
            ? gt`Commands you can start with one click, in every project.`
            : gt`Commands you can start with one click on ${{ machine: scope.label }}.`
      }
      action={
        <div className="flex items-center gap-2">
          {importMenu}
          <AddButton label={gt`New action`} disabled={disabled} onClick={onAdd} />
        </div>
      }
    >
      <div className="mt-3">
        {fileInvalid ? (
          <p className="pb-2 text-sm text-warning-foreground">
            <T>The project's t3.json has a mistake in it, so its actions are left out.</T>
          </p>
        ) : null}
        {scripts.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            <T>None yet.</T>
          </p>
        ) : null}
        {scripts.map((script) => {
          const shortcut = shortcutLabelForCommand(keybindings, commandForProjectScript(script.id));
          return (
            <Row
              key={script.id}
              name={script.name}
              help={<code className="font-mono">{script.command}</code>}
              control={
                <>
                  {shortcut ? (
                    <span className="text-xs text-muted-foreground">{shortcut}</span>
                  ) : null}
                  <ButtonControl disabled={disabled} onClick={() => onEdit(script)}>
                    <T context="verb, opens an editor">Edit</T>
                  </ButtonControl>
                </>
              }
            />
          );
        })}
      </div>
    </SubScreen>
  );
}
