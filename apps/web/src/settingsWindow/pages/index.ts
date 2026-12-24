import { lazy, type ComponentType, type LazyExoticComponent } from "react";

import type { SettingsPageId } from "../registry";

export const SETTINGS_PAGE_COMPONENTS: Readonly<
  Record<SettingsPageId, LazyExoticComponent<ComponentType>>
> = {
  "look-theme": lazy(() => import("./LookTheme")),
  "look-text": lazy(() => import("./LookText")),
  "look-session-list": lazy(() => import("./LookSessionList")),
  "look-chat": lazy(() => import("./LookChat")),
  "look-files": lazy(() => import("./LookFilesAndDiffs")),
  keyboard: lazy(() => import("./Keyboard")),
  "sessions-new": lazy(() => import("./SessionsNewSessions")),
  "sessions-messages": lazy(() => import("./SessionsSendingMessages")),
  "sessions-settle": lazy(() => import("./SessionsSettleAndArchive")),
  "sessions-limits": lazy(() => import("./SessionsLimitsAndRestarts")),
  "sessions-notifications": lazy(() => import("./SessionsNotifications")),
  "agents-accounts": lazy(() => import("./AgentsAccountsAndModels")),
  "agents-skills": lazy(() => import("./AgentsSkills")),
  "agents-instructions": lazy(() => import("./AgentsInstructions")),
  "agents-tools": lazy(() => import("./AgentsTools")),
  "agents-browser": lazy(() => import("./AgentsBrowser")),
  "agents-devices": lazy(() => import("./AgentsDevices")),
  "agents-automations": lazy(() => import("./AgentsAutomations")),
  "git-projects": lazy(() => import("./GitProjects")),
  "git-pull-requests": lazy(() => import("./GitPullRequests")),
  "git-issues": lazy(() => import("./GitIssues")),
  "git-worktrees": lazy(() => import("./GitWorktrees")),
  "machines-list": lazy(() => import("./MachinesMyMachines")),
  "machines-network": lazy(() => import("./MachinesNetwork")),
  "machines-secrets": lazy(() => import("./MachinesSecrets")),
  "machines-storage": lazy(() => import("./MachinesStorageAndUpkeep")),
  "voice-dictation": lazy(() => import("./VoiceDictation")),
  "voice-read-aloud": lazy(() => import("./VoiceReadAloud")),
  "voice-capture": lazy(() => import("./VoiceScreenCapture")),
  "advanced-experiments": lazy(() => import("./AdvancedExperiments")),
  "advanced-diagnostics": lazy(() => import("./AdvancedDiagnostics")),
  updates: lazy(() => import("./Updates")),
  about: lazy(() => import("./About")),
};
