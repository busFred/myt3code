/**
 * The skill folders and instruction files agents read on this machine, for Settings. Every call
 * names a path, and only what `locations` lists is reachable, by its name and by the real file
 * behind any link.
 */
// oxlint-disable effecttsgo/node-builtin-import -- links must be told from what they lead to, and files created without following one, which Effect's FileSystem cannot do
import * as NodeFSP from "node:fs/promises";

import {
  AgentFilesError,
  type AgentFileEntry,
  type AgentFileFolder,
  type AgentFileReadInput,
  type AgentFileReadResult,
  type AgentFileWriteInput,
  type AgentAddedInstructions,
  type AgentAddedInstructionsInput,
  type AgentInstructionFiles,
  type AgentInstructions,
  type AgentSkillFiles,
  type SkillAddedResult,
  type SkillCreateInput,
  type SkillFileRemoveInput,
  type SkillImportInput,
  type SkillRepository,
  type SkillRepositoryInput,
} from "@t3tools/contracts/agentFiles";
import {
  ClaudeSettings,
  CodexSettings,
  resolveProviderInstanceEnabled,
} from "@t3tools/contracts/settings";
import {
  ProviderDriverKind,
  type ProviderInstanceConfig,
} from "@t3tools/contracts/providerInstance";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { isNetworkPath } from "@t3tools/shared/path";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";
import { resolveAntigravityUserHome } from "../provider/Drivers/AntigravitySkills.ts";
import { resolveClaudeHomePath } from "../provider/Drivers/ClaudeHome.ts";
import { resolveCodexHomeLayout } from "../provider/Drivers/CodexHomeLayout.ts";
import { deriveProviderInstanceConfigMap } from "../provider/ProviderInstanceRegistryHydration.ts";
import * as ServerSettings from "../serverSettings.ts";
import { isWithinRoot } from "../workspace/KnownWorkspaces.ts";
import * as WorkspaceFileSystem from "../workspace/WorkspaceFileSystem.ts";
import { addedInstructions as buildAddedInstructions } from "./addedInstructions.ts";
import { digestOrNull } from "./codexCopies.ts";
import * as SkillEdits from "./SkillEdits.ts";

const MAX_FOLDER_ENTRIES = 1_500;
const MAX_FOLDER_DEPTH = 10;
const MAX_IMPORT_FILES = 2_000;
const MAX_IMPORT_BYTES = 50 * 1024 * 1024;
// `.in_use` is where Claude marks a plugin version its sessions run.
const UNLISTED_NAMES = new Set(["node_modules", "__pycache__", ".venv", ".DS_Store", ".in_use"]);
const SKILL_FILE = "SKILL.md";

const decodeClaudeSettings = Schema.decodeUnknownOption(ClaudeSettings);
const decodeCodexSettings = Schema.decodeUnknownOption(CodexSettings);
const decodeFolders = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(Schema.NonEmptyString)),
);
const decodeInstalledPlugins = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ plugins: Schema.Record(Schema.String, Schema.Array(Schema.Unknown)) }),
  ),
);
const decodeInstall = Schema.decodeUnknownOption(
  Schema.Struct({ scope: Schema.String, installPath: Schema.NonEmptyString }),
);
const decodeMarketplaces = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);
const decodeMarketplace = Schema.decodeUnknownOption(
  Schema.Struct({ installLocation: Schema.NonEmptyString }),
);
const decodeManifest = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      name: Schema.NonEmptyString,
      plugins: Schema.Array(Schema.Struct({ name: Schema.String, source: Schema.Unknown })),
    }),
  ),
);

interface Repository {
  readonly name: string;
  readonly agent?: string;
  readonly path: string;
  readonly editable: boolean;
  readonly linked: boolean;
  readonly usedFromCopy: boolean;
  readonly folders: ReadonlyArray<{ readonly name: string; readonly path: string }>;
}
interface AgentInstructionPaths {
  readonly agent: string;
  readonly driver: ProviderDriverKind;
  readonly files: ReadonlyArray<string>;
  /** Shown only once they exist. */
  readonly extraFiles: ReadonlyArray<string>;
  readonly folders: ReadonlyArray<string>;
}
interface Root {
  readonly path: string;
  readonly editable: boolean;
}
/** Known paths with links resolved, except a known file's own last link. */
interface RealRoots {
  readonly folders: ReadonlyArray<Root>;
  readonly files: ReadonlyArray<string>;
}

const fail = (failure: AgentFilesError["failure"], message: string, cause?: unknown) =>
  new AgentFilesError({ failure, message, ...(cause === undefined ? {} : { cause }) });

const isAgentFilesError = Schema.is(AgentFilesError);
const errorCode = (cause: unknown) => (cause as NodeJS.ErrnoException | undefined)?.code;

const attempt = <A>(message: string, run: () => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    catch: (cause) => {
      if (isAgentFilesError(cause)) return cause;
      return errorCode(cause) === "EEXIST"
        ? fail("already_exists", "Something with this name is already there.", cause)
        : fail("operation_failed", message, cause);
    },
  });

const orNull = <A>(promise: Promise<A>): Promise<A | null> => promise.catch(() => null);

/** A missing path resolves to where it would be created; one behind a dangling link to null. */
const realPathOf = async (path: Path.Path, target: string) => {
  for (let existing = target; ; existing = path.dirname(existing)) {
    const real = await orNull(NodeFSP.realpath(existing));
    if (real !== null) return path.join(real, path.relative(existing, target));
    const entry = await orNull(NodeFSP.lstat(existing));
    if (entry !== null || path.dirname(existing) === existing) return null;
  }
};

/** A known file may itself be a link, so only its folder is resolved. */
const realFileOf = async (path: Path.Path, target: string) => {
  const folder = await realPathOf(path, path.dirname(target));
  return folder === null ? null : path.join(folder, path.basename(target));
};

const hasGitSegment = (path: Path.Path, target: string) =>
  target.split(path.sep).some(WorkspaceFileSystem.isGitMetadataName);

const isFolder = async (target: string) =>
  (await orNull(NodeFSP.stat(target)))?.isDirectory() === true;
const isFile = async (target: string) => (await orNull(NodeFSP.stat(target)))?.isFile() === true;

const accessTo = (path: Path.Path, roots: RealRoots, realPath: string) => {
  const folders = roots.folders.filter((root) => isWithinRoot(path, realPath, root.path));
  const known =
    !hasGitSegment(path, realPath) && (folders.length > 0 || roots.files.includes(realPath));
  return { known, editable: known && folders.every((root) => root.editable) };
};

/** `SKILL.md` first, then a plugin's skills, then folders, then files. */
const entryRank = (name: string, folder: boolean) =>
  name === SKILL_FILE ? 0 : folder ? (name === "skills" ? 1 : 2) : 3;

async function listFolder(path: Path.Path, roots: RealRoots, folder: string) {
  const entries: Array<AgentFileEntry> = [];
  let truncated = false;
  const visit = async (directory: string, prefix: string, depth: number): Promise<void> => {
    const found = await orNull(NodeFSP.readdir(directory, { withFileTypes: true }));
    const shown = (found ?? [])
      .filter(
        (entry) =>
          !UNLISTED_NAMES.has(entry.name) && !WorkspaceFileSystem.isGitMetadataName(entry.name),
      )
      .toSorted(
        (left, right) =>
          entryRank(left.name, left.isDirectory()) - entryRank(right.name, right.isDirectory()) ||
          left.name.localeCompare(right.name),
      );
    for (const entry of shown) {
      if (entries.length >= MAX_FOLDER_ENTRIES) {
        truncated = true;
        return;
      }
      const target = path.join(directory, entry.name);
      const relative = prefix + entry.name;
      if (entry.isDirectory()) {
        entries.push({ path: relative, kind: "folder" });
        if (depth >= MAX_FOLDER_DEPTH) truncated = true;
        else await visit(target, `${relative}/`, depth + 1);
      } else if (entry.isFile()) {
        entries.push({ path: relative, kind: "file" });
      } else if (entry.isSymbolicLink()) {
        const real = await orNull(NodeFSP.realpath(target));
        const opens = real !== null && accessTo(path, roots, real).known && (await isFile(real));
        entries.push(
          opens ? { path: relative, kind: "file", isLink: true } : { path: relative, kind: "link" },
        );
      }
    }
  };
  await visit(folder, "", 1);
  return { entries, truncated };
}

/** The skills or plugins of a repository's working copy; none when it holds neither. */
async function repositoryFolders(path: Path.Path, root: string) {
  const manifestText = await orNull(
    NodeFSP.readFile(path.join(root, ".claude-plugin", "marketplace.json"), "utf8"),
  );
  const manifest = Option.getOrUndefined(decodeManifest(manifestText));
  if (manifest !== undefined) {
    const folders: Array<{ readonly name: string; readonly path: string }> = [];
    for (const plugin of manifest.plugins) {
      if (typeof plugin.source !== "string") continue;
      const folder = path.resolve(root, plugin.source);
      const real = await orNull(NodeFSP.realpath(folder));
      if (real !== null && isWithinRoot(path, real, root) && (await isFolder(real))) {
        folders.push({ name: plugin.name, path: real });
      }
    }
    return { name: manifest.name, folders };
  }
  const name = path.basename(root);
  if (await isFile(path.join(root, SKILL_FILE))) return { name, folders: [{ name, path: root }] };
  for (const parent of [path.join(root, "skills"), root]) {
    const names = (await orNull(NodeFSP.readdir(parent, { withFileTypes: true }))) ?? [];
    const folders: Array<{ readonly name: string; readonly path: string }> = [];
    for (const entry of names) {
      const folder = path.join(parent, entry.name);
      if (entry.isDirectory() && (await isFile(path.join(folder, SKILL_FILE)))) {
        folders.push({ name: entry.name, path: folder });
      }
    }
    if (folders.length > 0) {
      return { name, folders: folders.toSorted((a, b) => a.name.localeCompare(b.name)) };
    }
  }
  return { name, folders: [] };
}

const foldersIn = async (folder: string) =>
  ((await orNull(NodeFSP.readdir(folder, { withFileTypes: true }))) ?? [])
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
    .map((entry) => entry.name)
    .toSorted((left, right) => left.localeCompare(right));

/**
 * Codex runs plugins from `plugins/cache/<marketplace>/<plugin>/<version>`. An update can leave the
 * version before it there, so the one installed last counts.
 */
async function codexRepositories(path: Path.Path, codexHome: string) {
  const cache = await orNull(NodeFSP.realpath(path.join(codexHome, "plugins", "cache")));
  if (cache === null) return [];
  const repositories: Array<Repository> = [];
  for (const marketplace of await foldersIn(cache)) {
    const folders: Array<{ readonly name: string; readonly path: string }> = [];
    for (const plugin of await foldersIn(path.join(cache, marketplace))) {
      const versions: Array<{ readonly path: string; readonly at: number }> = [];
      for (const version of await foldersIn(path.join(cache, marketplace, plugin))) {
        const folder = path.join(cache, marketplace, plugin, version);
        if (!(await isFolder(path.join(folder, "skills")))) continue;
        versions.push({ path: folder, at: (await NodeFSP.stat(folder)).mtimeMs });
      }
      const latest = versions.toSorted((left, right) => right.at - left.at)[0];
      if (latest !== undefined) folders.push({ name: plugin, path: latest.path });
    }
    if (folders.length > 0) {
      repositories.push({
        name: marketplace,
        agent: "Codex",
        path: path.join(cache, marketplace),
        editable: false,
        linked: false,
        usedFromCopy: false,
        folders,
      });
    }
  }
  return repositories;
}

export class AgentFiles extends Context.Service<
  AgentFiles,
  {
    /** Plugin repositories agents load skills from, and the user's own skills. */
    readonly skills: Effect.Effect<AgentSkillFiles, AgentFilesError>;
    /** The instruction files of each agent that is switched on. */
    readonly instructions: Effect.Effect<AgentInstructionFiles, AgentFilesError>;
    /** The text T3 Code itself adds to an agent's sessions. */
    readonly addedInstructions: (
      input: AgentAddedInstructionsInput,
    ) => Effect.Effect<AgentAddedInstructions, AgentFilesError>;
    readonly read: (
      input: AgentFileReadInput,
    ) => Effect.Effect<AgentFileReadResult, AgentFilesError>;
    /** Fails when the file no longer holds `previousContents`, or when a new one already exists. */
    readonly write: (input: AgentFileWriteInput) => Effect.Effect<void, AgentFilesError>;
    readonly createSkill: (
      input: SkillCreateInput,
    ) => Effect.Effect<SkillAddedResult, AgentFilesError>;
    /** Copies a skill folder in. */
    readonly importSkill: (
      input: SkillImportInput,
    ) => Effect.Effect<SkillAddedResult, AgentFilesError>;
    /**
     * Deletes a skill of the user's own, or something in one, for good. A link goes and what it
     * leads to stays; nothing is deleted through one.
     */
    readonly remove: (input: SkillFileRemoveInput) => Effect.Effect<void, AgentFilesError>;
    /** The working copies that are linked, by their real folders. */
    readonly linkedFolders: Effect.Effect<ReadonlyArray<string>, AgentFilesError>;
    /** Lists a repository's working copy, so its skills can be edited. */
    readonly linkRepository: (input: SkillRepositoryInput) => Effect.Effect<void, AgentFilesError>;
    /** Forgets a linked working copy and leaves its files alone. */
    readonly unlinkRepository: (
      input: SkillRepositoryInput,
    ) => Effect.Effect<void, AgentFilesError>;
  }
>()("t3/agentFiles/AgentFiles") {}

const make = Effect.gen(function* () {
  const path = yield* Path.Path;
  const fileSystem = yield* FileSystem.FileSystem;
  const config = yield* ServerConfig.ServerConfig;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const files = yield* WorkspaceFileSystem.WorkspaceFileSystem;
  const edits = yield* SkillEdits.SkillEdits;
  const linksPath = path.join(config.stateDir, "linked-skill-repositories.json");
  const changes = yield* Semaphore.make(1);

  const settings = serverSettings.getSettings.pipe(
    Effect.mapError((cause) => fail("operation_failed", "Could not read the settings.", cause)),
  );

  const readLinks = attempt("Could not read the linked repositories.", async () => {
    const text = await NodeFSP.readFile(linksPath, "utf8").catch((cause: unknown) => {
      if (errorCode(cause) === "ENOENT") return "[]";
      throw cause;
    });
    return Option.getOrThrow(decodeFolders(text));
  });
  const writeLinks = (folders: ReadonlyArray<string>) =>
    writeFileStringAtomically({
      filePath: linksPath,
      contents: `${JSON.stringify(folders, null, 2)}\n`,
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.mapError((cause) =>
        fail("operation_failed", "Could not save the linked repositories.", cause),
      ),
    );

  const locations = Effect.fn("AgentFiles.locations")(
    function* () {
      const home = yield* HostProcess.HomeDirectory;
      const env = yield* HostProcess.Environment;
      const platform = yield* HostProcess.Platform;
      const instances = Object.values(deriveProviderInstanceConfigMap(yield* settings)).filter(
        resolveProviderInstanceEnabled,
      );
      const of = (driver: string) => instances.filter((instance) => instance.driver === driver);
      // An instance's own environment can move its home, as it does when T3 starts the agent.
      const variable = (instance: ProviderInstanceConfig, name: string) => {
        const value = instance.environment?.findLast((entry) => entry.name === name)?.value;
        return (typeof value === "string" ? value : env[name])?.trim() ?? "";
      };
      const unique = (values: ReadonlyArray<string>) => [...new Set(values)];

      const claudeHomes: Array<string> = [];
      for (const instance of of("claudeAgent")) {
        const claude = decodeClaudeSettings(instance.config ?? {});
        if (Option.isNone(claude)) continue;
        claudeHomes.push(
          yield* resolveClaudeHomePath(claude.value, {
            CLAUDE_CONFIG_DIR: variable(instance, "CLAUDE_CONFIG_DIR"),
          }),
        );
      }
      const codexHomes: Array<string> = [];
      for (const instance of of("codex")) {
        const codex = decodeCodexSettings(instance.config ?? {});
        if (Option.isNone(codex)) continue;
        const codexHome = variable(instance, "CODEX_HOME");
        // Managed Codex keeps its configured home and sets CODEX_HOME itself at launch.
        const moved =
          codex.value.setupMode !== "managed" &&
          codex.value.homePath.trim() === "" &&
          codexHome !== "";
        const layout = yield* resolveCodexHomeLayout(
          moved ? { ...codex.value, homePath: codexHome } : codex.value,
        );
        codexHomes.push(layout.sharedHomePath);
      }
      const geminiHomes = of("antigravity").map((instance) =>
        path.join(
          resolveAntigravityUserHome(
            platform,
            {
              HOME: variable(instance, "HOME"),
              USERPROFILE: variable(instance, "USERPROFILE"),
              HOMEDRIVE: variable(instance, "HOMEDRIVE"),
              HOMEPATH: variable(instance, "HOMEPATH"),
            },
            home,
          ),
          ".gemini",
        ),
      );
      // Muse 1.5.5 opens `$XDG_CONFIG_HOME/muse/AGENTS.md`, as a trace of its file calls shows.
      const museHomes = of("muse").map((instance) =>
        path.join(variable(instance, "XDG_CONFIG_HOME") || path.join(home, ".config"), "muse"),
      );

      const own = new Map<string, Array<string>>();
      const addOwn = (agent: string, folders: ReadonlyArray<string>) => {
        for (const folder of folders) {
          const agents = own.get(folder) ?? [];
          if (!agents.includes(agent)) agents.push(agent);
          own.set(folder, agents);
        }
      };
      addOwn(
        "Claude",
        claudeHomes.map((folder) => path.join(folder, "skills")),
      );
      if (codexHomes.length > 0) addOwn("Codex", [path.join(home, ".agents", "skills")]);
      addOwn(
        "Codex",
        codexHomes.map((folder) => path.join(folder, "skills")),
      );
      addOwn(
        "Antigravity",
        geminiHomes.map((folder) => path.join(folder, "config", "skills")),
      );
      addOwn(
        "Antigravity",
        geminiHomes.map((folder) => path.join(folder, "antigravity-cli", "skills")),
      );
      if (museHomes.length > 0) {
        addOwn("Muse", [
          ...museHomes.map((folder) => path.join(folder, "skills")),
          ...[".agents", ".claude", ".codex"].map((folder) => path.join(home, folder, "skills")),
        ]);
      }

      const agent = (
        name: string,
        driver: string,
        homes: ReadonlyArray<string>,
        names: {
          readonly files: ReadonlyArray<string>;
          readonly extraFiles?: ReadonlyArray<string>;
          readonly folders?: ReadonlyArray<string>;
        },
      ): ReadonlyArray<AgentInstructionPaths> => {
        const below = (found: ReadonlyArray<string> = []) =>
          unique(homes).flatMap((folder) => found.map((file) => path.join(folder, file)));
        return homes.length === 0
          ? []
          : [
              {
                agent: name,
                driver: ProviderDriverKind.make(driver),
                files: below(names.files),
                extraFiles: below(names.extraFiles),
                folders: below(names.folders),
              },
            ];
      };
      const instructionPaths = [
        ...agent("Claude", "claudeAgent", claudeHomes, {
          files: ["CLAUDE.md"],
          folders: ["rules"],
        }),
        // Codex reads AGENTS.override.md in place of AGENTS.md when it has text.
        ...agent("Codex", "codex", codexHomes, {
          files: ["AGENTS.md"],
          extraFiles: ["AGENTS.override.md"],
        }),
        ...agent("Antigravity", "antigravity", geminiHomes, { files: ["AGENTS.md", "GEMINI.md"] }),
        ...agent("Muse", "muse", museHomes, { files: ["AGENTS.md"] }),
      ];

      const linkedFolders = yield* readLinks;
      const repositories = yield* attempt("Could not read the plugin folders.", async () => {
        const linked: Array<Repository> = [];
        for (const folder of linkedFolders) {
          const real = await orNull(NodeFSP.realpath(folder));
          // A linked folder that is gone stays listed, so it can be unlinked.
          const content =
            real === null
              ? { name: path.basename(folder), folders: [] }
              : await repositoryFolders(path, real);
          linked.push({
            ...content,
            path: folder,
            editable: true,
            linked: true,
            usedFromCopy: false,
          });
        }
        const installed = new Map<string, Repository>();
        for (const claudeHome of unique(claudeHomes)) {
          const plugins = path.join(claudeHome, "plugins");
          const readText = (name: string) =>
            orNull(NodeFSP.readFile(path.join(plugins, name), "utf8"));
          const marketplaces = Option.getOrElse(
            decodeMarketplaces(await readText("known_marketplaces.json")),
            () => ({}) as Record<string, unknown>,
          );
          const installs = Option.getOrElse(
            decodeInstalledPlugins(await readText("installed_plugins.json")),
            () => ({ plugins: {} as Record<string, ReadonlyArray<unknown>> }),
          );
          const pluginsRoot = await realPathOf(path, plugins);
          for (const [key, entries] of Object.entries(installs.plugins)) {
            const separator = key.lastIndexOf("@");
            if (separator <= 0) continue;
            const marketplace = key.slice(separator + 1);
            const install = entries
              .flatMap((entry) => Option.toArray(decodeInstall(entry)))
              .find((entry) => entry.scope === "user");
            const real = install && (await realPathOf(path, install.installPath));
            // The list is a file anything here can write; it must not open up other folders.
            if (!real || pluginsRoot === null || !isWithinRoot(path, real, pluginsRoot)) continue;
            const known = Option.getOrUndefined(decodeMarketplace(marketplaces[marketplace]));
            const existing = installed.get(marketplace);
            installed.set(marketplace, {
              name: marketplace,
              path: known?.installLocation ?? path.dirname(real),
              editable: false,
              linked: false,
              usedFromCopy: false,
              folders: [
                ...(existing?.folders ?? []),
                { name: key.slice(0, separator), path: real },
              ],
            });
          }
        }
        const codexPlugins: Array<Repository> = [];
        for (const codexHome of unique(codexHomes)) {
          codexPlugins.push(...(await codexRepositories(path, codexHome)));
        }
        return { linked, installed: [...installed.values(), ...codexPlugins] };
      });
      return { home, own, instructionPaths, ...repositories };
    },
    Effect.provideService(Path.Path, path),
  );
  type Locations = Effect.Success<ReturnType<typeof locations>>;

  const realRoots = (found: Locations) =>
    attempt("Could not read the skill folders.", async (): Promise<RealRoots> => {
      const folders = [
        ...[...own(found), ...found.instructionPaths.flatMap((agent) => agent.folders)].map(
          (folder) => ({ path: folder, editable: true }),
        ),
        ...[...found.linked, ...found.installed].flatMap((repository) =>
          repository.folders.map((folder) => ({
            path: folder.path,
            editable: repository.editable,
          })),
        ),
      ];
      const knownFiles = [
        ...found.instructionPaths.flatMap((agent) => [...agent.files, ...agent.extraFiles]),
        // Agents share one file by linking theirs to it.
        path.join(found.home, ".agents", "AGENTS.md"),
      ];
      const realHome = await orNull(NodeFSP.realpath(found.home));
      const resolved = await Promise.all(
        folders.map(async (folder) => ({
          ...folder,
          path: await realPathOf(path, folder.path),
        })),
      );
      return {
        // A link that makes the home folder a skills folder must not open all of it.
        folders: resolved.flatMap(({ path: real, editable }) =>
          real === null || realHome === null || isWithinRoot(path, realHome, real)
            ? []
            : [{ path: real, editable }],
        ),
        files: (await Promise.all(knownFiles.map((file) => realFileOf(path, file)))).filter(
          (file) => file !== null,
        ),
      };
    });

  const own = (found: Locations) => [...found.own.keys()];

  /** A linked working copy stands in for the installed copy of the same repository. */
  const listedRepositories = ({ linked, installed }: Locations): ReadonlyArray<Repository> => [
    ...linked.map((repository) => ({
      ...repository,
      usedFromCopy: installed.some(({ name }) => name === repository.name),
    })),
    ...installed.filter(({ name }) => !linked.some((repository) => repository.name === name)),
  ];

  /**
   * Codex's copies of the plugins of each listed repository, by the repository's path. Only one whose
   * files equal the plugin's, as listed or as Claude has it: any other holds something of its own.
   */
  const codexCopies = async (found: Locations) => {
    const copies = new Map<string, Array<string>>();
    const skillsFolder = path.join(found.home, ".agents", "skills");
    if (!(found.own.get(skillsFolder) ?? []).includes("Codex")) return copies;
    for (const repository of listedRepositories(found)) {
      if (repository.agent !== undefined) continue;
      for (const { name, path: listed } of repository.folders) {
        if (path.basename(name) !== name) continue;
        const copy = path.join(skillsFolder, name);
        if ((await orNull(NodeFSP.lstat(copy)))?.isDirectory() !== true) continue;
        const digest = await digestOrNull(copy, "codex");
        if (digest === null) continue;
        const installed = found.installed
          .find((other) => other.agent === undefined && other.name === repository.name)
          ?.folders.find((folder) => folder.name === name)?.path;
        const isCopy =
          digest === (await digestOrNull(listed, "claude")) ||
          (installed !== undefined && digest === (await digestOrNull(installed, "claude")));
        if (isCopy) copies.set(repository.path, [...(copies.get(repository.path) ?? []), copy]);
      }
    }
    return copies;
  };
  const tilde = (home: string, target: string) =>
    isWithinRoot(path, target, home) ? path.join("~", path.relative(home, target)) : target;

  const skills = Effect.fn("AgentFiles.skills")(function* () {
    const found = yield* locations();
    const roots = yield* realRoots(found);
    const show = (target: string) => tilde(found.home, target);
    return yield* attempt("Could not list the skills.", async (): Promise<AgentSkillFiles> => {
      const folderOf = async (name: string, folder: string): Promise<AgentFileFolder> => ({
        name,
        path: folder,
        location: show(folder),
        agents: [],
        ...(await listFolder(path, roots, folder)),
      });
      const copies = await codexCopies(found);
      const hidden = new Set([...copies.values()].flat());
      const repositories: Array<SkillRepository> = [];
      for (const repository of listedRepositories(found)) {
        repositories.push({
          ...repository,
          location: show(repository.path),
          ...(copies.has(repository.path) ? { codexCopies: true } : {}),
          folders: await Promise.all(
            repository.folders.map((folder) => folderOf(folder.name, folder.path)),
          ),
        });
      }
      const ownFolders: Array<{
        readonly name: string;
        readonly path: string;
        readonly real: string | null;
        readonly isLink: boolean;
        readonly agents: ReadonlyArray<string>;
      }> = [];
      for (const [folder, agents] of found.own) {
        for (const entry of (await orNull(NodeFSP.readdir(folder, { withFileTypes: true }))) ??
          []) {
          const { name } = entry;
          // Claude keeps skills it syncs from the user's account in `synced`.
          if (name.startsWith(".") || (name === "synced" && agents.includes("Claude"))) continue;
          const target = path.join(folder, name);
          if (hidden.has(target)) continue;
          const isLink = entry.isSymbolicLink();
          const real = await orNull(NodeFSP.realpath(target));
          if (real === null ? !isLink : !(await isFolder(real))) continue;
          ownFolders.push({ name, path: target, real, isLink, agents });
        }
      }
      const ownSkills = new Map<string, AgentFileFolder>();
      // The folder itself before the links to it, so deleting the row deletes the skill.
      for (const { name, path: target, real, isLink, agents } of ownFolders.toSorted(
        (left, right) => Number(left.isLink) - Number(right.isLink),
      )) {
        const key = real ?? target;
        const existing = ownSkills.get(key);
        if (existing !== undefined) {
          ownSkills.set(key, {
            ...existing,
            agents: [...new Set([...existing.agents, ...agents])],
          });
          continue;
        }
        const listed =
          real !== null && accessTo(path, roots, real).known
            ? { ...(await folderOf(name, target)), ...(isLink ? { isLink } : {}) }
            : {
                name,
                path: target,
                location: show(target),
                linksTo: show(real ?? (await NodeFSP.readlink(target))),
                entries: [],
                truncated: false,
              };
        ownSkills.set(key, { ...listed, agents });
      }
      return {
        repositories,
        ownSkills: [...ownSkills.values()].toSorted((a, b) => a.name.localeCompare(b.name)),
        ownLocations: [...found.own].map(([folder, agents]) => ({
          path: folder,
          location: show(folder),
          agents,
        })),
      };
    });
  });

  const instructions = Effect.fn("AgentFiles.instructions")(function* () {
    const found = yield* locations();
    const roots = yield* realRoots(found);
    const show = (target: string) => tilde(found.home, target);
    return yield* attempt("Could not list the instruction files.", async () => {
      const agents: Array<AgentInstructions> = [];
      for (const { agent, driver, files: paths, extraFiles, folders } of found.instructionPaths) {
        const extras: Array<string> = [];
        for (const file of extraFiles) if (await isFile(file)) extras.push(file);
        agents.push({
          agent,
          driver,
          files: await Promise.all(
            [...paths, ...extras].map(async (file) => {
              const linked = (await orNull(NodeFSP.lstat(file)))?.isSymbolicLink() === true;
              const real = linked ? await orNull(NodeFSP.realpath(file)) : null;
              return {
                name: path.basename(file),
                path: file,
                location: show(file),
                exists: await isFile(file),
                ...(real === null ? {} : { linksTo: show(real) }),
              };
            }),
          ),
          onlyForAgent: await Promise.all(
            folders.map(async (folder) => ({
              name: path.basename(folder),
              path: folder,
              location: show(folder),
              agents: [agent],
              ...(await listFolder(path, roots, folder)),
            })),
          ),
        });
      }
      return { agents };
    });
  });

  const addedInstructions: AgentFiles["Service"]["addedInstructions"] = Effect.fn(
    "AgentFiles.addedInstructions",
  )(function* ({ driver }) {
    const contents = yield* buildAddedInstructions(driver, (yield* settings).agentFeedback.mode);
    return contents === undefined
      ? yield* fail("not_found", "T3 Code shows no added instructions for this agent.")
      : { contents: contents.trim() };
  });

  /** The real file behind a known path, or where a missing one would be created. */
  const resolve = Effect.fn("AgentFiles.resolve")(function* (requested: string) {
    const outside = fail("outside", "This file is not in a skill or instruction folder.");
    if (!path.isAbsolute(requested) || isNetworkPath(requested)) return yield* outside;
    const target = path.resolve(requested);
    const found = yield* locations();
    const roots = yield* realRoots(found);
    const known =
      [
        ...own(found),
        ...found.instructionPaths.flatMap((agent) => agent.folders),
        ...[...found.linked, ...found.installed].flatMap((repository) =>
          repository.folders.map((folder) => folder.path),
        ),
      ].some((folder) => isWithinRoot(path, target, folder)) ||
      found.instructionPaths.some((agent) =>
        [...agent.files, ...agent.extraFiles].includes(target),
      );
    if (!known || hasGitSegment(path, target)) return yield* outside;
    const resolved = yield* attempt("Could not open this file.", async () => ({
      real: await realPathOf(path, target),
      exists: (await orNull(NodeFSP.lstat(target))) !== null,
    }));
    if (resolved.real === null) {
      return yield* fail("outside", "This link leads to a file that does not exist.");
    }
    const access = accessTo(path, roots, resolved.real);
    if (!access.known) {
      return yield* fail(
        "outside",
        `This is a link to ${tilde(found.home, resolved.real)}, outside the known folders.`,
      );
    }
    return { real: resolved.real, exists: resolved.exists, editable: access.editable };
  });

  const read: AgentFiles["Service"]["read"] = Effect.fn("AgentFiles.read")(function* (input) {
    const file = yield* resolve(input.path);
    if (!file.exists) {
      return { contents: "", exists: false, editable: file.editable, truncated: false };
    }
    const result = yield* files
      .readFile({ cwd: path.dirname(file.real), relativePath: file.real })
      .pipe(
        Effect.mapError((cause) =>
          cause._tag === "WorkspaceBinaryFileError"
            ? fail("not_text", "This file is not text.", cause)
            : fail("operation_failed", "Could not read this file.", cause),
        ),
      );
    return {
      contents: result.contents,
      exists: true,
      editable: file.editable && !result.truncated,
      truncated: result.truncated,
    };
  });

  const noteEdit = Effect.fn("AgentFiles.noteEdit")(function* (file: string) {
    const linked = yield* readLinks.pipe(Effect.orElseSucceed(() => []));
    if (linked.some((folder) => isWithinRoot(path, file, folder))) yield* edits.saved(file);
  });

  const write: AgentFiles["Service"]["write"] = Effect.fn("AgentFiles.write")(function* (input) {
    const file = yield* resolve(input.path);
    if (!file.editable) {
      return yield* fail("read_only", "A plugin manager keeps this copy, so it is read-only.");
    }
    if (input.previousContents === null) {
      yield* attempt("Could not create this file.", async () => {
        await NodeFSP.mkdir(path.dirname(file.real), { recursive: true });
        await NodeFSP.writeFile(file.real, input.contents, { flag: "wx" });
      });
      return yield* noteEdit(file.real);
    }
    if (!file.exists) return yield* fail("changed_on_disk", "This file was deleted meanwhile.");
    yield* files
      .writeHostFile({
        cwd: path.dirname(file.real),
        relativePath: file.real,
        contents: input.contents,
        previousContents: input.previousContents,
      })
      .pipe(
        Effect.mapError((cause) =>
          cause._tag === "WorkspaceFileChangedError"
            ? fail("changed_on_disk", "This file changed on disk after it was opened.", cause)
            : fail("operation_failed", "Could not save this file.", cause),
        ),
      );
    yield* noteEdit(file.real);
  });

  const ownLocation = Effect.fn("AgentFiles.ownLocation")(function* (requested: string) {
    const found = yield* locations();
    if (!found.own.has(requested)) {
      return yield* fail("outside", "This is not a folder for your own skills.");
    }
    yield* attempt("Could not create the skills folder.", () =>
      NodeFSP.mkdir(requested, { recursive: true }),
    );
    return requested;
  });

  const createSkill: AgentFiles["Service"]["createSkill"] = Effect.fn("AgentFiles.createSkill")(
    function* (input) {
      const folder = path.join(yield* ownLocation(input.location), input.name);
      const file = path.join(folder, SKILL_FILE);
      const description =
        input.description?.replace(/\s+/g, " ").trim() || "Say here when an agent should use this.";
      yield* attempt("Could not create the skill.", async () => {
        await NodeFSP.mkdir(folder);
        await NodeFSP.writeFile(
          file,
          `---\nname: ${input.name}\ndescription: ${JSON.stringify(description)}\n---\n\n# ${input.name}\n`,
          { flag: "wx" },
        );
      });
      return { path: file, skippedLinks: 0 };
    },
  );

  /** The folder may be a link to one that holds more than skills, such as the user's documents. */
  const isInSkill = async (location: string, target: string) => {
    for (let folder = target; folder !== location; folder = path.dirname(folder)) {
      if (await isFile(path.join(folder, SKILL_FILE))) return true;
    }
    return false;
  };

  const remove: AgentFiles["Service"]["remove"] = Effect.fn("AgentFiles.remove")(function* (input) {
    const outside = fail("outside", "This is not one of your own skills.");
    if (!path.isAbsolute(input.path) || isNetworkPath(input.path)) return yield* outside;
    const target = path.resolve(input.path);
    const found = yield* locations();
    const roots = yield* realRoots(found);
    const location = own(found).find(
      (folder) => target !== folder && isWithinRoot(path, target, folder),
    );
    if (
      location === undefined ||
      path.relative(location, target).startsWith(".") ||
      hasGitSegment(path, target)
    ) {
      return yield* outside;
    }
    yield* attempt("Could not delete this.", async () => {
      const [realLocation, realParent] = await Promise.all([
        NodeFSP.realpath(location),
        NodeFSP.realpath(path.dirname(target)),
      ]);
      // A link on the way there would delete in the folder it leads to.
      const reachedThroughLink =
        realParent !== path.join(realLocation, path.relative(location, path.dirname(target)));
      if (reachedThroughLink || !accessTo(path, roots, realParent).editable) throw outside;
      const real = path.join(realParent, path.basename(target));
      const entry = await NodeFSP.lstat(real);
      const leadsNowhere = entry.isSymbolicLink() && (await orNull(NodeFSP.stat(real))) === null;
      if (!leadsNowhere && !(await isInSkill(location, target))) throw outside;
      if (entry.isDirectory()) await NodeFSP.rm(real, { recursive: true });
      else await NodeFSP.unlink(real);
    });
  });

  const hostFolder = Effect.fn("AgentFiles.hostFolder")(function* (requested: string) {
    const home = yield* HostProcess.HomeDirectory;
    const folder = expandHomePath(requested.trim(), home);
    if (!path.isAbsolute(folder) || isNetworkPath(folder)) {
      return yield* fail("not_allowed", "Choose a folder on this machine.");
    }
    const real = yield* attempt("Could not open this folder.", () => realPathOf(path, folder));
    if (real === null || !(yield* Effect.promise(() => isFolder(real)))) {
      return yield* fail("not_found", "This folder does not exist.");
    }
    const realHome = (yield* Effect.promise(() => realPathOf(path, home))) ?? home;
    if (isNetworkPath(real) || isWithinRoot(path, realHome, real)) {
      return yield* fail("not_allowed", "Choose the folder of the skills themselves.");
    }
    return real;
  });

  const importSkill: AgentFiles["Service"]["importSkill"] = Effect.fn("AgentFiles.importSkill")(
    function* (input) {
      const location = yield* ownLocation(input.location);
      const source = yield* hostFolder(input.folder);
      const name = path.basename(source);
      if (name.startsWith(".")) {
        return yield* fail("not_allowed", "The folder's name can't start with a dot.");
      }
      const target = path.join(location, name);
      const realLocation = yield* attempt("Could not open the skills folder.", () =>
        NodeFSP.realpath(location),
      );
      if (isWithinRoot(path, realLocation, source)) {
        return yield* fail("not_allowed", "This folder holds the skills folder itself.");
      }
      const isSkill = yield* Effect.promise(async () => {
        const entry = await orNull(NodeFSP.lstat(path.join(source, SKILL_FILE)));
        return entry?.isFile() === true;
      });
      if (!isSkill) return yield* fail("no_skills", "This folder has no SKILL.md.");
      const scan = yield* attempt("Could not read this folder.", async () => {
        let count = 0;
        let bytes = 0;
        let skippedLinks = 0;
        const pending = [source];
        for (let folder = pending.pop(); folder !== undefined; folder = pending.pop()) {
          for (const entry of await NodeFSP.readdir(folder, { withFileTypes: true })) {
            if (WorkspaceFileSystem.isGitMetadataName(entry.name)) continue;
            const child = path.join(folder, entry.name);
            if (entry.isSymbolicLink()) skippedLinks += 1;
            else if (entry.isDirectory()) pending.push(child);
            else if (entry.isFile()) {
              count += 1;
              bytes += (await NodeFSP.lstat(child)).size;
            }
            if (count > MAX_IMPORT_FILES || bytes > MAX_IMPORT_BYTES) return null;
          }
        }
        return { skippedLinks };
      });
      if (scan === null) {
        return yield* fail("too_large", "This folder is too large to be a skill.");
      }
      yield* changes.withPermits(1)(
        attempt("Could not import this folder.", async () => {
          if ((await orNull(NodeFSP.lstat(target))) !== null) {
            throw Object.assign(new Error(`${target} exists`), { code: "EEXIST" });
          }
          // Copied beside its place and renamed, so a copy that stops halfway is never a skill.
          const staging = await NodeFSP.mkdtemp(path.join(location, ".importing-"));
          try {
            const copy = path.join(staging, name);
            await NodeFSP.cp(source, copy, {
              recursive: true,
              filter: async (child) => {
                if (WorkspaceFileSystem.isGitMetadataName(path.basename(child))) return false;
                const entry = await NodeFSP.lstat(child);
                return entry.isDirectory() || entry.isFile();
              },
            });
            await NodeFSP.rename(copy, target);
          } finally {
            await NodeFSP.rm(staging, { recursive: true, force: true });
          }
        }).pipe(Effect.uninterruptible),
      );
      return { path: path.join(target, SKILL_FILE), skippedLinks: scan.skippedLinks };
    },
  );

  const linkRepository: AgentFiles["Service"]["linkRepository"] = Effect.fn(
    "AgentFiles.linkRepository",
  )(function* (input) {
    const folder = yield* hostFolder(input.folder);
    const found = yield* locations();
    const managed = yield* attempt("Could not read the plugin folders.", async () => {
      const claudePlugins = own(found).map((skillsFolder) =>
        realPathOf(path, path.join(path.dirname(skillsFolder), "plugins")),
      );
      return (await Promise.all(claudePlugins)).filter((plugins) => plugins !== null);
    });
    if (managed.some((plugins) => isWithinRoot(path, folder, plugins))) {
      return yield* fail(
        "not_allowed",
        "A plugin manager keeps this copy and replaces it at its next update. Link your own working copy.",
      );
    }
    const content = yield* attempt("Could not read this folder.", () =>
      repositoryFolders(path, folder),
    );
    if (content.folders.length === 0) {
      return yield* fail("no_skills", "This folder has no skills or plugins.");
    }
    yield* changes.withPermits(1)(
      Effect.gen(function* () {
        const linked = yield* readLinks;
        if (!linked.includes(folder)) yield* writeLinks([...linked, folder]);
      }),
    );
  });

  const unlinkRepository: AgentFiles["Service"]["unlinkRepository"] = Effect.fn(
    "AgentFiles.unlinkRepository",
  )(function* (input) {
    yield* changes.withPermits(1)(
      Effect.gen(function* () {
        const linked = yield* readLinks;
        yield* writeLinks(linked.filter((folder) => folder !== input.folder));
      }),
    );
  });

  return AgentFiles.of({
    skills: skills(),
    instructions: instructions(),
    addedInstructions,
    read,
    write,
    createSkill,
    importSkill,
    remove,
    linkedFolders: readLinks,
    linkRepository,
    unlinkRepository,
  });
});

export const layer = Layer.effect(AgentFiles, make).pipe(Layer.provide(SkillEdits.layer));
