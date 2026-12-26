import { lazy, type ComponentType, type LazyExoticComponent } from "react";

import type { SettingsPageId } from "../registry";

interface PageModule {
  readonly default: ComponentType;
}

const loaders = new Map<LazyExoticComponent<ComponentType>, () => Promise<unknown>>();

/**
 * React keeps a spinner up for 300 ms once it is drawn, also when the page came at once. A page
 * loaded before it is drawn needs none: its module is given to React without a wait.
 */
function settingsPage(load: () => Promise<PageModule>): LazyExoticComponent<ComponentType> {
  let loaded: PageModule | undefined;
  const loadOnce = () => load().then((module) => (loaded = module));
  const component = lazy(() => {
    const module = loaded;
    if (module === undefined) return loadOnce();
    return {
      // oxlint-disable-next-line unicorn/no-thenable -- React.lazy takes an answer at once only from a thenable
      then: (resolve: (value: PageModule) => void) => resolve(module),
    } as Promise<PageModule>;
  });
  loaders.set(component, loadOnce);
  return component;
}

/** Loads a page's code before it is drawn. One that cannot load says so when it is drawn. */
export const preloadSettingsPage = (page: SettingsPageId): Promise<unknown> =>
  loaders
    .get(SETTINGS_PAGE_COMPONENTS[page])?.()
    .catch(() => undefined) ?? Promise.resolve();

export const SETTINGS_PAGE_COMPONENTS: Readonly<
  Record<SettingsPageId, LazyExoticComponent<ComponentType>>
> = {
  "look-theme": settingsPage(() => import("./LookTheme")),
  "look-text": settingsPage(() => import("./LookText")),
  "look-session-list": settingsPage(() => import("./LookSessionList")),
  "look-chat": settingsPage(() => import("./LookChat")),
  "look-files": settingsPage(() => import("./LookFilesAndDiffs")),
  keyboard: settingsPage(() => import("./Keyboard")),
  "sessions-new": settingsPage(() => import("./SessionsNewSessions")),
  "sessions-messages": settingsPage(() => import("./SessionsSendingMessages")),
  "sessions-settle": settingsPage(() => import("./SessionsSettleAndArchive")),
  "sessions-limits": settingsPage(() => import("./SessionsLimitsAndRestarts")),
  "sessions-notifications": settingsPage(() => import("./SessionsNotifications")),
  "agents-accounts": settingsPage(() => import("./AgentsAccountsAndModels")),
  "agents-skills": settingsPage(() => import("./AgentsSkills")),
  "agents-instructions": settingsPage(() => import("./AgentsInstructions")),
  "agents-tools": settingsPage(() => import("./AgentsTools")),
  "agents-browser": settingsPage(() => import("./AgentsBrowser")),
  "agents-devices": settingsPage(() => import("./AgentsDevices")),
  "agents-automations": settingsPage(() => import("./AgentsAutomations")),
  "git-projects": settingsPage(() => import("./GitProjects")),
  "git-pull-requests": settingsPage(() => import("./GitPullRequests")),
  "git-issues": settingsPage(() => import("./GitIssues")),
  "git-worktrees": settingsPage(() => import("./GitWorktrees")),
  "machines-list": settingsPage(() => import("./MachinesMyMachines")),
  "machines-network": settingsPage(() => import("./MachinesNetwork")),
  "machines-secrets": settingsPage(() => import("./MachinesSecrets")),
  "machines-storage": settingsPage(() => import("./MachinesStorageAndUpkeep")),
  "voice-dictation": settingsPage(() => import("./VoiceDictation")),
  "voice-read-aloud": settingsPage(() => import("./VoiceReadAloud")),
  "voice-capture": settingsPage(() => import("./VoiceScreenCapture")),
  "advanced-experiments": settingsPage(() => import("./AdvancedExperiments")),
  "advanced-diagnostics": settingsPage(() => import("./AdvancedDiagnostics")),
  updates: settingsPage(() => import("./Updates")),
  about: settingsPage(() => import("./About")),
};
