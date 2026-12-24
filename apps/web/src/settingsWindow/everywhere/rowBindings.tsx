import {
  PREVIEW_ZOOM_LEVELS,
  type WorktreeCleanup,
  type WorktreeCleanupRules,
} from "@t3tools/contracts";
import {
  MAX_APPEARANCE_CONTRAST,
  MAX_CHAT_LINE_WIDTH,
  MAX_GLASS_OPACITY,
  MAX_SIDEBAR_AUTO_SETTLE_AFTER_DAYS,
  MIN_APPEARANCE_CONTRAST,
  MIN_CHAT_LINE_WIDTH,
  MIN_GLASS_OPACITY,
  MIN_SIDEBAR_AUTO_SETTLE_AFTER_DAYS,
} from "@t3tools/contracts/settings";
import { PREVIEW_VIEWPORT_PRESETS } from "@t3tools/shared/previewViewport";
import { cloudSpeechLanguages } from "@t3tools/shared/speech";
import type * as Schema from "effect/Schema";
import { msg, part, plural } from "gt-react";

import { compareLanguageLabels, languageLabel } from "~/components/settings/SpeechLanguageSelect";
import { runtimeModeConfig, runtimeModeOptions } from "~/components/chat/runtimeModeConfig";

import type { SettingId } from "../registry";
import { modelKind } from "./modelKind";
import { screenKind } from "./screenKind";
import type { SettingPart } from "./scopes";
import type { SettingChoice, SettingKind } from "./settingKinds";
import { textKind } from "./textKind";

type Json = Schema.Json;

/** What a row shows: a server setting, or `client.` and an app setting; several at once by name. */
export interface RowBinding {
  readonly setting: string | ReadonlyArray<string>;
  readonly part?: SettingPart;
  readonly kind: SettingKind;
}

const SWITCH: SettingKind = { kind: "switch" };
const choice = (
  ...options: ReadonlyArray<readonly [Json, SettingChoice["label"]]>
): SettingKind => ({
  kind: "choice",
  options: options.map(([value, label]) => ({ value, label })),
});
const duration = (unit: SettingChoice["label"], ms: number, max: number): SettingKind => ({
  kind: "number",
  unit,
  min: 0,
  max,
  read: (value) => Math.round((typeof value === "number" ? value : 0) / ms),
  write: (value) => value * ms,
});

const record = (value: Json) => value as Readonly<Record<string, Json>>;
const fieldOf = (key: string, fallback: Json = null): SettingPart => ({
  read: (whole) => record(whole)[key] ?? fallback,
  write: (whole, value) => ({ ...record(whole), [key]: value }),
});
const orDefault = (fallback: Json): SettingPart => ({
  read: (whole) => whole ?? fallback,
  write: (_whole, value) => value,
});

const NO_CLEANUP: WorktreeCleanupRules = {
  worktreeKeepWhen: "uncommitted-changes",
  worktreeAfterDays: null,
  worktreeSettledAfterDays: null,
  worktreeOnMerge: false,
  worktreeOnDelete: false,
  worktreeUnchanged: false,
};
const cleanupRules = (whole: Json): WorktreeCleanupRules => {
  const policy = whole as unknown as WorktreeCleanup;
  return policy?.mode === "custom" ? policy.rules : NO_CLEANUP;
};
const cleanupRule = (rule: keyof WorktreeCleanupRules): SettingPart => ({
  read: (whole) => cleanupRules(whole)[rule],
  write: (whole, value) =>
    ({ mode: "custom", rules: { ...cleanupRules(whole), [rule]: value } }) as Json,
});

const DAYS = (after: ReadonlyArray<number>): SettingKind => ({
  kind: "choice",
  options: [
    ...after.map((days) => ({ value: days, label: msg`After ${{ days }} days` })),
    { value: null, label: msg("Never") },
  ],
});

const countText = (list: Json, of: "choice" | "action") => {
  const count = Array.isArray(list) ? list.length : 0;
  return of === "choice"
    ? msg`${plural(
        { count },
        { one: part`${{ count }} choice`, other: part`${{ count }} choices` },
      )}`
    : msg`${plural(
        { count },
        { one: part`${{ count }} action`, other: part`${{ count }} actions` },
      )}`;
};

const LOGS = "storageCleanup.logsAfterDays";
const CAPTURES = "storageCleanup.browserArtifactsAfterDays";
const COLUMNS = "client.chatColumns";
const COLUMNS_FIT = "client.chatColumnsFit";

const SOUNDS = choice(
  ["bus-bell", msg("Bus bell")],
  ["meow", msg("Meow")],
  ["t3-attention", msg("T3 attention")],
  ["t3-done", msg("T3 done")],
  ["own", msg("My own file")],
  ["none", msg("None")],
);
const VOLUME: SettingKind = { kind: "number", unit: "%", max: 100 };
const FONT = textKind({ empty: msg("T3 Code's own") });

/**
 * The setting behind each row that draws its control itself or comes from an older panel, for its
 * ⋯ window. `SwitchRow`, `SelectRow` and `NumberRow` bring their own. A row that may differ and is
 * in neither has no ⋯.
 */
export const ROW_BINDINGS: Readonly<Partial<Record<SettingId, RowBinding>>> = {
  "color-scheme": {
    setting: "client.appearanceMode",
    kind: choice(["system", msg("System")], ["light", msg("Light")], ["dark", msg("Dark")]),
  },
  "setting-appearance-contrast": {
    setting: "client.appearanceContrast",
    kind: { kind: "number", min: MIN_APPEARANCE_CONTRAST, max: MAX_APPEARANCE_CONTRAST, step: 5 },
  },
  "setting-glass-opacity": {
    setting: "client.glassOpacity",
    kind: { kind: "number", unit: "%", min: MIN_GLASS_OPACITY, max: MAX_GLASS_OPACITY, step: 5 },
  },
  "panel-animations": {
    setting: "client.panelAnimationDurationMs",
    kind: choice([100, msg("Fast")], [200, msg("Normal")], [0, msg("Off")]),
  },
  "environment-identification": {
    setting: "client.environmentIdentificationMode",
    kind: {
      kind: "choice",
      other: msg("None"),
      options: [
        { value: "artwork", label: msg("None") },
        { value: "nightly-artwork", label: msg("Night sky") },
        { value: "dev-artwork", label: msg("Blueprint") },
      ],
    },
  },
  "interface-font": { setting: "client.fontFamilySans", kind: FONT },
  "separate-fonts": { setting: "client.typographyAdvanced", kind: SWITCH },
  "prompt-font": { setting: "client.fontFamilyComposer", kind: FONT },
  "code-font": { setting: "client.fontFamilyCode", kind: FONT },
  "terminal-font": { setting: "client.fontFamilyTerminal", kind: FONT },
  "chat-columns": {
    setting: [COLUMNS, COLUMNS_FIT],
    part: {
      read: (whole) =>
        record(whole)[COLUMNS_FIT] === true ? "fit" : (record(whole)[COLUMNS] ?? 1),
      write: (whole, value) =>
        value === "fit"
          ? { ...record(whole), [COLUMNS_FIT]: true }
          : { [COLUMNS]: value, [COLUMNS_FIT]: false },
    },
    kind: choice([1, "1"], [2, "2"], [3, "3"], [4, "4"], ["fit", msg("As many as fit")]),
  },
  "chat-width": {
    setting: "client.chatLineWidth",
    kind: {
      kind: "number",
      unit: msg("characters"),
      min: MIN_CHAT_LINE_WIDTH,
      max: MAX_CHAT_LINE_WIDTH,
      none: msg("T3 Code's own width"),
    },
  },
  "default-diff-file-state": {
    setting: "client.diffFilesCollapsed",
    kind: choice([false, msg({ context: "files start expanded" })`Open`], [true, msg("Folded")]),
  },

  "resize-image-attachments": { setting: "client.resizeImageAttachments", kind: SWITCH },
  "voice-raw-audio": { setting: "client.voiceRawAudio", kind: SWITCH },
  "speech-post-processing": { setting: "client.voiceCleanup", kind: SWITCH },
  "close-window-behavior": {
    setting: "client.closeWindowBehavior",
    kind: choice(
      ["tray", msg("Keep running")],
      ["app-only", msg("Quit, agents keep working")],
      ["app-and-service", msg("Quit everything")],
      ["ask", msg("Ask")],
    ),
  },
  "snooze-options": {
    setting: "snoozePresets",
    kind: screenKind("snooze", (presets) => countText(presets, "choice")),
  },
  "project-actions": {
    setting: "defaultProjectScripts",
    kind: screenKind("actions", (scripts) => countText(scripts, "action")),
  },
  "speech-language": {
    setting: "client.speechLanguage",
    kind: choice(
      ["auto", msg("Automatic")],
      ...cloudSpeechLanguages.languages
        .toSorted((left, right) => compareLanguageLabels(left, right, "en"))
        .map((code) => [code, languageLabel(code)] as const),
    ),
  },
  "default-model": {
    setting: "defaultModelSelection",
    kind: modelKind("agent", msg("Automatic")),
  },
  "fallback-model": { setting: "fallbackModelSelection", kind: modelKind("agent", msg("None")) },
  "default-permissions": {
    setting: "defaultRuntimeMode",
    kind: choice(
      ...runtimeModeOptions.map((mode) => [mode, runtimeModeConfig[mode].label] as const),
    ),
  },
  "new-threads": {
    setting: "defaultThreadEnvMode",
    part: orDefault("local"),
    kind: choice(["worktree", msg("New worktree")], ["local", msg("Project folder")]),
  },
  "text-generation-model": { setting: "textGenerationModelSelection", kind: modelKind("text") },
  "thread-title-instructions": {
    setting: "threadTitleInstructions",
    kind: textKind({ empty: msg("None"), lines: true }),
  },
  "usage-limits-show-used": {
    setting: "client.usageLimitsShowUsed",
    kind: choice([false, msg("What is left")], [true, msg("What is used")]),
  },
  "auto-settle-inactive-threads": {
    setting: "sidebarAutoSettleAfterDays",
    part: {
      read: (days) => days !== null,
      write: (days, on) => (on === true ? (days ?? 7) : null),
    },
    kind: SWITCH,
  },
  "days-before-auto-settle": {
    setting: "sidebarAutoSettleAfterDays",
    kind: {
      kind: "number",
      unit: msg("days"),
      min: MIN_SIDEBAR_AUTO_SETTLE_AFTER_DAYS,
      max: MAX_SIDEBAR_AUTO_SETTLE_AFTER_DAYS,
      none: msg("Never"),
    },
  },
  "notify-needs-you": {
    setting: "client.notifyNeedsYouAlert",
    part: orDefault(false),
    kind: SWITCH,
  },
  "notify-needs-you-sound": {
    setting: "client.notifyNeedsYouSound",
    part: orDefault("bus-bell"),
    kind: SOUNDS,
  },
  "notify-needs-you-volume": { setting: "client.notifyNeedsYouVolume", kind: VOLUME },
  "notify-finished": {
    setting: "client.notifyFinishedAlert",
    part: orDefault(false),
    kind: SWITCH,
  },
  "notify-finished-sound": {
    setting: "client.notifyFinishedSound",
    part: orDefault("t3-done"),
    kind: SOUNDS,
  },
  "notify-finished-volume": { setting: "client.notifyFinishedVolume", kind: VOLUME },

  "speech-translate": { setting: "client.speechTranslateToEnglish", kind: SWITCH },
  "speech-streaming": { setting: "client.speechStreaming", kind: SWITCH },
  "speech-correction-word": {
    setting: "client.speechCorrectionWord",
    kind: textKind({ empty: "sorry", maxLength: 50 }),
  },
  "speech-cleanup-instructions": {
    setting: "client.speechPostProcessingPrompt",
    part: {
      read: (prompt) =>
        record(prompt).mode === "custom" ? (record(prompt).customInstructions ?? "") : "",
      write: (_prompt, text) => ({
        mode: text === "" ? "default" : "custom",
        customInstructions: text,
      }),
    },
    kind: textKind({ empty: msg("T3 Code's own"), lines: true }),
  },
  "speech-post-processing-model": {
    setting: "speechPostProcessingModelSelection",
    kind: modelKind("text", msg("Same as titles")),
  },
  "snap-shot-accessibility": { setting: "client.snapShotIncludeAccessibility", kind: SWITCH },
  "snap-shot-sound": {
    setting: ["client.snapShotPlaySound", "client.snapShotSound"],
    part: {
      read: (whole) =>
        record(whole)["client.snapShotPlaySound"] === false
          ? "none"
          : (record(whole)["client.snapShotSound"] ?? "soft-pop"),
      write: (whole, value) =>
        value === "none"
          ? { ...record(whole), "client.snapShotPlaySound": false }
          : { "client.snapShotPlaySound": true, "client.snapShotSound": value },
    },
    kind: choice(
      ["soft-pop", msg("Soft pop")],
      ["camera-shutter", msg("Camera")],
      ["none", msg("None")],
    ),
  },
  "snap-shot-flash": { setting: "client.snapShotFlash", kind: SWITCH },
  "snap-shot-animations": { setting: "client.snapShotAnimations", kind: SWITCH },

  // These rows bring the same binding; a project's own screen needs it here.
  "start-from-origin": { setting: "newWorktreesStartFromOrigin", kind: SWITCH },
  "response-streaming": {
    setting: "responseStreamingMode",
    kind: choice(["paragraph", msg("Paragraph")], ["turn", msg("Whole turn")]),
  },
  "auto-settle-merged-threads": { setting: "sidebarAutoSettleOnMerge", kind: SWITCH },
  "keep-threads-with-pull-requests": {
    setting: "sidebarAutoSettleKeepPullRequests",
    kind: SWITCH,
  },
  "continue-threads-after-server-update": {
    setting: "continueThreadsAfterServerUpdate",
    kind: SWITCH,
  },

  "agent-feedback": {
    setting: "agentFeedback",
    part: fieldOf("mode", "off"),
    kind: choice(
      ["on-request", msg("Only when you ask")],
      ["auto", msg("Automatic")],
      ["off", msg({ context: "setting value" })`Off`],
    ),
  },

  "keep-awake-while-agents-work": { setting: "keepAwakeWhileAgentsWork", kind: SWITCH },
  "background-activity": {
    setting: "backgroundActivityProfile",
    kind: choice(
      ["balanced", msg("Balanced")],
      ["performance", msg("Fast")],
      ["battery-saver", msg("Save battery")],
    ),
  },
  "storage-artifacts": {
    setting: [CAPTURES, LOGS],
    part: {
      read: (whole) => record(whole)[CAPTURES] ?? null,
      write: (_whole, days) => ({ [CAPTURES]: days, [LOGS]: days }),
    },
    kind: DAYS([7, 14, 30, 90]),
  },

  "provider-health-check-interval": {
    setting: "providerHealthRefreshInterval",
    kind: duration(msg("minutes"), 60_000, 1_440),
  },
  "mcp-gateway-beta": { setting: "mcpGatewayEnabled", kind: SWITCH },
  "agent-browser-access": { setting: "enableAgentBrowserAccess", kind: SWITCH },
  "browser-auto-show-floating-preview": {
    setting: "client.browserAutoShowFloatingPreview",
    kind: SWITCH,
  },
  "browser-link-target": {
    setting: "client.browserLinkTarget",
    kind: choice(["system", msg("My browser")], ["app", msg("T3 Code")]),
  },
  "browser-search-engine": {
    setting: "client.browserSearchEngine",
    kind: choice(
      ["duckduckgo", "DuckDuckGo"],
      ["google", "Google"],
      ["bing", "Bing"],
      ["brave", "Brave"],
      ["kagi", "Kagi"],
      ["ecosia", "Ecosia"],
      ["custom", msg({ context: "search engine" })`My own`],
    ),
  },
  "browser-default-viewport": {
    setting: "client.browserDefaultViewport",
    kind: choice(
      [{ _tag: "fill" }, msg({ context: "browser tab size" })`Fill`],
      ...PREVIEW_VIEWPORT_PRESETS.map(
        ({ id, width, height, label }) =>
          [{ _tag: "preset", width, height, presetId: id }, label] as const,
      ),
    ),
  },
  "browser-default-zoom": {
    setting: "client.browserDefaultZoomFactor",
    kind: choice(
      ...PREVIEW_ZOOM_LEVELS.map((level) => [level, `${Math.round(level * 100)}%`] as const),
    ),
  },
  "browser-default-appearance": {
    setting: "client.browserDefaultAppearance",
    kind: choice(["system", msg("System")], ["light", msg("Light")], ["dark", msg("Dark")]),
  },
  "browser-recording-frame-rate": {
    setting: "client.browserRecordingFrameRate",
    kind: choice([30, "30 fps"], [60, "60 fps"]),
  },
  "browser-recording-key-presses": {
    setting: "client.browserRecordingShowKeyPresses",
    kind: SWITCH,
  },
  "browser-recording-mouse-presses": {
    setting: "client.browserRecordingShowMousePresses",
    kind: SWITCH,
  },
  "device-hub": { setting: "enableDeviceSupport", kind: SWITCH },
  "agent-device-access": { setting: "enableAgentDeviceAccess", kind: SWITCH },
  "simlock-hosts": { setting: "simlockDeviceHostsEnabled", kind: SWITCH },
  "workflows-beta": { setting: "workflowsEnabled", kind: SWITCH },
  "workflow-skipped-runs": {
    setting: "workflowSkippedRunsKept",
    kind: { kind: "number", unit: msg("runs"), max: 10_000 },
  },

  "ghq-clone-layout": { setting: "ghqCloneLayout", kind: SWITCH },
  "automatic-pull": { setting: "defaultAutoPull", kind: SWITCH },
  "git-fetch-interval": {
    setting: "automaticGitFetchInterval",
    kind: duration(msg("seconds"), 1_000, 86_400),
  },
  "source-control-writer-model": {
    setting: "sourceControlWriterModelSelection",
    kind: modelKind("text", msg("Same as titles")),
  },
  "source-control-writing-style": {
    setting: "sourceControlWritingStyle",
    part: fieldOf("mode", "repo_conventions"),
    kind: choice(
      ["repo_conventions", msg("Like the repository")],
      ["conventional_commits", msg("Conventional commits")],
      ["custom", msg({ context: "writing style" })`My own`],
    ),
  },
  "follow-change-request-templates": {
    setting: "sourceControlWritingStyle",
    part: fieldOf("followChangeRequestTemplates", true),
    kind: SWITCH,
  },
  "pull-request-merge-method": {
    setting: "pullRequestMergeMethod",
    kind: choice(
      [null, msg("Like last time")],
      ["squash", msg("Squash")],
      ["merge", msg({ context: "pull request merge method" })`Merge`],
      ["rebase", msg("Rebase")],
    ),
  },
  "remove-agent-credits-on-merge": { setting: "removeAgentCreditsOnMerge", kind: SWITCH },
  "review-guides": { setting: "reviewGuidesEnabled", kind: SWITCH },
  "review-guide-model": {
    setting: "reviewGuideModelSelection",
    kind: modelKind("guide", msg("Same as writing")),
  },
  "review-guide-instructions": {
    setting: "reviewGuideInstructions",
    kind: textKind({ empty: msg("None"), lines: true }),
  },
  "worktree-branch-naming": {
    setting: "branchNamingMode",
    kind: choice(
      ["semantic", msg("From your message")],
      ["static", msg("Fixed prefix")],
      ["custom", msg({ context: "branch names" })`My own`],
    ),
  },
  "worktree-submodules": {
    setting: "worktreeSubmodules",
    part: orDefault("recursive"),
    kind: choice(
      ["recursive", msg({ context: "git submodules" })`All`],
      ["top-level", msg("Top level")],
      ["none", msg("None")],
    ),
  },
  "worktree-fast-checkout": { setting: "fastWorktreeCheckout", kind: SWITCH },
  "storage-worktrees": {
    setting: "worktreeCleanup",
    part: cleanupRule("worktreeAfterDays"),
    kind: DAYS([7, 14, 30, 90]),
  },
  "storage-worktree-keep-when": {
    setting: "worktreeCleanup",
    part: cleanupRule("worktreeKeepWhen"),
    kind: choice(
      ["any-local-files", msg("Any local files")],
      ["uncommitted-changes", msg("Uncommitted changes")],
      ["tracked-changes", msg("Changed tracked files")],
    ),
  },
};

export const BRANCH_PREFIX: RowBinding = {
  setting: "branchNamePrefix",
  kind: textKind({ empty: msg("No prefix") }),
};
export const BRANCH_INSTRUCTIONS: RowBinding = {
  setting: "branchNameInstructions",
  kind: textKind({ empty: msg("None"), lines: true }),
};
export const WRITING_INSTRUCTIONS: RowBinding = {
  setting: "sourceControlWritingStyle",
  part: fieldOf("customInstructions", ""),
  kind: textKind({ empty: msg("None"), lines: true }),
};
export const SEARCH_ADDRESS: RowBinding = {
  setting: "client.browserCustomSearchUrl",
  kind: textKind({ empty: msg("None"), placeholder: "https://example.com/search?q=%s" }),
};

/** The rows of "More rules", which the registry does not list. */
export const WORKTREE_RULE_BINDINGS = {
  settled: {
    setting: "worktreeCleanup",
    part: cleanupRule("worktreeSettledAfterDays"),
    kind: DAYS([1, 7, 14, 30]),
  },
  merged: { setting: "worktreeCleanup", part: cleanupRule("worktreeOnMerge"), kind: SWITCH },
  deleted: { setting: "worktreeCleanup", part: cleanupRule("worktreeOnDelete"), kind: SWITCH },
  unchanged: { setting: "worktreeCleanup", part: cleanupRule("worktreeUnchanged"), kind: SWITCH },
} satisfies Record<string, RowBinding>;
