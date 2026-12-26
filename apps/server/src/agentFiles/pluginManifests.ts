/** The plugins of a marketplace folder, and where each one's version is written. */
import { PluginName } from "@t3tools/contracts/agentFiles";
import * as Schema from "effect/Schema";

export const MARKETPLACE_FILE = ".claude-plugin/marketplace.json";
export const pluginFile = (folder: string) =>
  folder === "" ? ".claude-plugin/plugin.json" : `${folder}/.claude-plugin/plugin.json`;

const isPluginName = Schema.is(PluginName);
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    return undefined;
  }
};

export interface ListedPlugin {
  readonly name: string;
  /** Below the marketplace folder, with `/`; empty for the folder itself. */
  readonly folder: string;
}

export interface Marketplace {
  readonly name: string;
  /** Those whose files are in the marketplace folder. Others come from somewhere else. */
  readonly plugins: ReadonlyArray<ListedPlugin>;
}

const folderOf = (source: unknown): string | null => {
  if (typeof source !== "string" || source.includes("\\") || /^(?:\/|[a-z]:)/i.test(source)) {
    return null;
  }
  const segments = source.split("/").filter((segment) => segment !== "" && segment !== ".");
  return segments.includes("..") ? null : segments.join("/");
};

/** Null for a file that lists no marketplace, or one whose name can't be used in a command. */
export function parseMarketplace(text: string): Marketplace | null {
  const manifest = parseJson(text);
  if (!isRecord(manifest) || !isPluginName(manifest.name) || !Array.isArray(manifest.plugins)) {
    return null;
  }
  return {
    name: manifest.name,
    plugins: manifest.plugins.flatMap((entry: unknown) => {
      if (!isRecord(entry) || !isPluginName(entry.name)) return [];
      const folder = folderOf(entry.source);
      return folder === null ? [] : [{ name: entry.name, folder }];
    }),
  };
}

/** `plugin` names an entry of a marketplace file; null reads a plugin's own file. */
const versionHolder = (json: unknown, plugin: string | null) => {
  if (!isRecord(json)) return undefined;
  if (plugin === null) return json;
  const entries = Array.isArray(json.plugins) ? json.plugins : [];
  return entries.find((entry): entry is Record<string, unknown> => {
    return isRecord(entry) && entry.name === plugin;
  });
};

export const readVersion = (text: string, plugin: string | null): string | undefined => {
  const version = versionHolder(parseJson(text), plugin)?.version;
  return typeof version === "string" && version !== "" ? version : undefined;
};

/** The version with its last number one higher; null when it doesn't end in a number. */
export function raised(version: string): string | null {
  const parts = /^(.*\D)?(\d{1,15})$/.exec(version);
  if (parts?.[2] === undefined) return null;
  return `${parts[1] ?? ""}${String(Number(parts[2]) + 1).padStart(parts[2].length, "0")}`;
}

/** `text` with only that version changed, so its layout stays; null when that can't be done. */
export function withVersion(text: string, plugin: string | null, version: string): string | null {
  const wanted = parseJson(text);
  const holder = versionHolder(wanted, plugin);
  if (holder === undefined) return null;
  const now = holder.version;
  holder.version = version;
  const result = JSON.stringify(wanted);
  for (const found of text.matchAll(/("version"\s*:\s*)("(?:[^"\\]|\\.)*")/g)) {
    if (parseJson(found[2] ?? "") !== now) continue;
    const changed =
      text.slice(0, found.index) +
      (found[1] ?? "") +
      JSON.stringify(version) +
      text.slice(found.index + found[0].length);
    if (JSON.stringify(parseJson(changed)) === result) return changed;
  }
  return null;
}
