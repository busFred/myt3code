import { useAtomValue } from "@effect/atom-react";
import {
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import { AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_RESOLVED_KEYBINDINGS } from "@t3tools/shared/keybindings";
import { resolveProjectScripts } from "@t3tools/shared/projectScripts";
import { projectScriptMenuLabel } from "@t3tools/shared/projectScriptsCopy";
import * as Atom from "effect/reactivity/Atom";
import { useGT, useMessages } from "gt-react";
import { PlayIcon } from "lucide-react";

import { useLayoutMode } from "../hooks/useSettings";
import { shortcutLabelForCommand } from "../keybindings";
import { commandForProjectScript, runThreadProjectScript } from "../projectScripts";
import { useProject } from "../state/entities";
import { serverEnvironment } from "../state/server";
import { useEnvironmentScope } from "../state/session";
import {
  ADDON_ICON_CLASS,
  ITEM_ICON_CLASS,
  type CommandPaletteSubmenuItem,
} from "./CommandPalette.logic";
import { ScriptIcon } from "./projectScriptEditor";
import { stackedThreadToast, toastManager } from "./ui/toast";

const NO_SETTINGS_ATOM = Atom.make(null);
const NO_CONFIG_ATOM = Atom.make(null);

/**
 * "Run project script…": the open thread's project scripts, run in that thread's chat. Only the
 * VS Code layout offers it; the other layout keeps scripts in the thread details card.
 */
export function useCommandPaletteProjectScriptItem(
  activeThread: {
    readonly environmentId: EnvironmentId;
    readonly id: ThreadId;
    readonly projectId: ProjectId | null;
  } | null,
): CommandPaletteSubmenuItem | null {
  const gt = useGT();
  const messages = useMessages();
  const environmentId = activeThread?.environmentId ?? null;
  const project = useProject(
    activeThread?.projectId
      ? scopeProjectRef(activeThread.environmentId, activeThread.projectId)
      : null,
  );
  const settings = useAtomValue(
    environmentId ? serverEnvironment.settingsValueAtom(environmentId) : NO_SETTINGS_ATOM,
  );
  const keybindings =
    useAtomValue(
      environmentId ? serverEnvironment.configValueAtom(environmentId) : NO_CONFIG_ATOM,
      (config) => config?.keybindings,
    ) ?? DEFAULT_RESOLVED_KEYBINDINGS;
  const canRun = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const vscodeLayout = useLayoutMode() === "vscode";
  if (!vscodeLayout || !activeThread || !project || !canRun) return null;
  const scripts = resolveProjectScripts(settings ?? DEFAULT_SERVER_SETTINGS, project);
  if (scripts.length === 0) return null;
  const threadKey = scopedThreadKey(scopeThreadRef(activeThread.environmentId, activeThread.id));

  return {
    kind: "submenu",
    value: "action:project-scripts",
    title: gt`Run project script…`,
    searchTerms: ["run", "script", "project script", "action", "task", project.title],
    icon: <PlayIcon className={ITEM_ICON_CLASS} />,
    addonIcon: <PlayIcon className={ADDON_ICON_CLASS} />,
    groups: [
      {
        value: "project-scripts",
        label: project.title,
        items: scripts.map((script) => ({
          kind: "action",
          value: `project-script:${script.id}`,
          title: projectScriptMenuLabel(script, messages),
          description: script.command,
          searchTerms: [script.name, script.command],
          icon: <ScriptIcon icon={script.icon} className={ITEM_ICON_CLASS} />,
          shortcutLabel: shortcutLabelForCommand(keybindings, commandForProjectScript(script.id)),
          run: async () => {
            if (runThreadProjectScript(threadKey, script.id)) return;
            toastManager.add(
              stackedThreadToast({
                type: "error",
                title: gt`Failed to run script "${{ name: script.name }}".`,
                description: gt`Open the chat to run its project scripts.`,
              }),
            );
          },
        })),
      },
    ],
  };
}
