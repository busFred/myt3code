/**
 * Updates this machine's own copies of plugins: Claude's, through its command, and Codex's folder
 * where there is one. A caller names plugins; where they come from is only what Claude here already
 * has, so nobody can bring in a source, a folder or a command.
 */
// oxlint-disable effecttsgo/node-builtin-import -- links must be told from what they lead to, which Effect's FileSystem cannot do
import * as NodeFSP from "node:fs/promises";

import {
  AgentFilesError,
  type PluginUpdated,
  type PluginUpdateInput,
  type PluginUpdateResult,
} from "@t3tools/contracts/agentFiles";
import { ClaudeSettings, resolveProviderInstanceEnabled } from "@t3tools/contracts/settings";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import { resolveClaudeSdkExecutablePath } from "../provider/Drivers/ClaudeExecutable.ts";
import {
  makeClaudeEnvironment,
  mergeClaudeProcessEnvironment,
  resolveClaudeHomePath,
} from "../provider/Drivers/ClaudeHome.ts";
import { deriveProviderInstanceConfigMap } from "../provider/ProviderInstanceRegistryHydration.ts";
import * as ServerSettings from "../serverSettings.ts";
import { isWithinRoot } from "../workspace/KnownWorkspaces.ts";
import { digestOrNull, findCodexCopy, replaceCodexCopy } from "./codexCopies.ts";
import { MARKETPLACE_FILE, parseMarketplace } from "./pluginManifests.ts";
import { claudeEnvironment, runCommand, shownOutput } from "./runCommand.ts";

// Claude's own limit for fetching a marketplace is two minutes.
const COMMAND_TIMEOUT = Duration.minutes(4);

const decodeClaudeSettings = Schema.decodeUnknownOption(ClaudeSettings);
const decodeMarketplaces = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);
const decodeMarketplace = Schema.decodeUnknownOption(
  Schema.Struct({ installLocation: Schema.NonEmptyString }),
);
const decodeInstalled = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ plugins: Schema.Record(Schema.String, Schema.Array(Schema.Unknown)) }),
  ),
);
const decodeInstall = Schema.decodeUnknownOption(
  Schema.Struct({ scope: Schema.Literal("user"), version: Schema.String }),
);
const decodeWritten = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.String)),
);

const orNull = <A>(promise: Promise<A>): Promise<A | null> => promise.catch(() => null);
const own = <A>(record: Readonly<Record<string, A>>, name: string): A | undefined =>
  Object.hasOwn(record, name) ? record[name] : undefined;

interface Account {
  /** Claude's plugin folder. */
  readonly plugins: string;
  readonly command: string;
  readonly env: NodeJS.ProcessEnv;
}

export class PluginUpdate extends Context.Service<
  PluginUpdate,
  {
    /** Goes on when the caller leaves. A plugin this machine doesn't have is `missing`. */
    readonly update: (
      input: PluginUpdateInput,
    ) => Effect.Effect<PluginUpdateResult, AgentFilesError>;
  }
>()("t3/agentFiles/PluginUpdate") {}

const make = Effect.gen(function* () {
  const runner = yield* ProcessRunner.ProcessRunner;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const serverScope = yield* Effect.scope;
  const oneAtATime = yield* Semaphore.make(1);
  // The digest of each copy T3 Code wrote last, by plugin and marketplace.
  const writtenPath = path.join(config.stateDir, "codex-skill-copies.json");

  /** Every Claude home of an account that is switched on, once. */
  const accounts = Effect.fn("PluginUpdate.accounts")(
    function* () {
      const settings = yield* serverSettings.getSettings.pipe(
        Effect.mapError(
          (cause) =>
            new AgentFilesError({
              failure: "operation_failed",
              message: "Could not read the settings.",
              cause,
            }),
        ),
      );
      const host = yield* HostProcess.Environment;
      const home = yield* HostProcess.HomeDirectory;
      const found = new Map<string, Account>();
      for (const instance of Object.values(deriveProviderInstanceConfigMap(settings))) {
        if (instance.driver !== "claudeAgent" || !resolveProviderInstanceEnabled(instance))
          continue;
        const claude = Option.getOrUndefined(decodeClaudeSettings(instance.config ?? {}));
        if (claude === undefined) continue;
        const own = yield* mergeClaudeProcessEnvironment(claude, instance.environment, host);
        const env = yield* makeClaudeEnvironment(claude, own);
        const plugins = path.join(yield* resolveClaudeHomePath(claude, env), "plugins");
        if (found.has(plugins)) continue;
        found.set(plugins, {
          plugins,
          command: yield* resolveClaudeSdkExecutablePath(
            expandHomePath(claude.binaryPath.trim() || "claude", home),
            env,
          ),
          env: yield* claudeEnvironment(env),
        });
      }
      return [...found.values()];
    },
    Effect.provideService(Path.Path, path),
    Effect.provideService(FileSystem.FileSystem, fileSystem),
  );

  const claude = (account: Account, args: ReadonlyArray<string>) =>
    // Only a shell runs these, and nothing here goes through one.
    /\.(?:cmd|bat|ps1)$/i.test(account.command)
      ? Effect.succeed({ code: null, stdout: "", stderr: "Claude's program was not found." })
      : runCommand(runner, {
          command: account.command,
          args,
          // No project's settings apply there.
          cwd: config.stateDir,
          env: account.env,
          timeout: COMMAND_TIMEOUT,
        });

  const readText = (file: string) => orNull(NodeFSP.readFile(file, "utf8"));
  /** Where Claude keeps the marketplace, if it fetched it itself. */
  const checkoutOf = async (account: Account, marketplace: string) => {
    const listed = Option.getOrElse(
      decodeMarketplaces(await readText(path.join(account.plugins, "known_marketplaces.json"))),
      () => ({}) as Record<string, unknown>,
    );
    const known = Option.getOrUndefined(decodeMarketplace(own(listed, marketplace)));
    if (known === undefined) return { isKnown: false, folder: null };
    const [folder, root] = await Promise.all([
      orNull(NodeFSP.realpath(known.installLocation)),
      orNull(NodeFSP.realpath(account.plugins)),
    ]);
    // The user's own folder, which Claude reads in place, can hold what was never sent.
    const isFetched = folder !== null && root !== null && isWithinRoot(path, folder, root);
    return { isKnown: true, folder: isFetched ? folder : null };
  };
  const versionOf = async (account: Account, id: string) => {
    const installed = Option.getOrUndefined(
      decodeInstalled(await readText(path.join(account.plugins, "installed_plugins.json"))),
    );
    return (own(installed?.plugins ?? {}, id) ?? [])
      .flatMap((entry) => Option.toArray(decodeInstall(entry)))
      .at(0)?.version;
  };
  /** A plugin's files in the marketplace; null when they come from somewhere else. */
  const sourceOf = async (checkout: string | null, plugin: string) => {
    if (checkout === null) return null;
    const listed = parseMarketplace((await readText(path.join(checkout, MARKETPLACE_FILE))) ?? "");
    const folder = listed?.plugins.find(({ name }) => name === plugin)?.folder;
    if (folder === undefined) return null;
    const real = await orNull(NodeFSP.realpath(path.join(checkout, ...folder.split("/"))));
    return real !== null && isWithinRoot(path, real, checkout) ? real : null;
  };
  /** The versions of a plugin this machine can tell an unedited copy by. */
  const knownVersions = async (
    account: Account,
    marketplace: string,
    plugin: string,
    checkout: string | null,
  ) => {
    const cache = path.join(account.plugins, "cache", marketplace, plugin);
    const folders = ((await orNull(NodeFSP.readdir(cache, { withFileTypes: true }))) ?? [])
      .filter((entry) => entry.isDirectory())
      .map((entry) => path.join(cache, entry.name));
    const source = await sourceOf(checkout, plugin);
    const digests: Array<string> = [];
    for (const folder of [...folders, ...(source === null ? [] : [source])]) {
      const digest = await digestOrNull(folder, "claude");
      if (digest !== null) digests.push(digest);
    }
    return digests;
  };

  const written = Effect.promise(async () =>
    Option.getOrElse(
      decodeWritten(await readText(writtenPath)),
      () => ({}) as Record<string, string>,
    ),
  );
  const rememberWritten = (id: string, digest: string) =>
    written.pipe(
      Effect.flatMap((copies) =>
        writeFileStringAtomically({
          filePath: writtenPath,
          contents: JSON.stringify({ ...copies, [id]: digest }),
        }),
      ),
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.ignoreCause({ log: "Warn", message: "codex-skill-copies.save-failed" }),
    );

  const updateNow = Effect.fn("PluginUpdate.updateNow")(function* ({
    marketplace,
    plugins,
  }: PluginUpdateInput) {
    const home = yield* HostProcess.HomeDirectory;
    const wanted = [...new Set(plugins)];
    const claudeResults = new Map<string, Pick<PluginUpdated, "claude" | "version">>();
    const known = new Map<string, Set<string>>();
    const sources = new Map<string, string>();
    let detail: string | null = null;
    const before = yield* written;
    for (const plugin of wanted) {
      const last = own(before, `${plugin}@${marketplace}`);
      known.set(plugin, new Set(last === undefined ? [] : [last]));
    }

    for (const account of yield* accounts()) {
      const checkout = yield* Effect.promise(() => checkoutOf(account, marketplace));
      if (!checkout.isKnown) continue;
      const installed: Array<{ readonly plugin: string; readonly version: string }> = [];
      for (const plugin of wanted) {
        const version = yield* Effect.promise(() => versionOf(account, `${plugin}@${marketplace}`));
        if (version === undefined) continue;
        installed.push({ plugin, version });
        // Read before Claude replaces them.
        for (const digest of yield* Effect.promise(() =>
          knownVersions(account, marketplace, plugin, checkout.folder),
        )) {
          known.get(plugin)?.add(digest);
        }
      }
      if (installed.length === 0) continue;
      const fetched = yield* claude(account, ["plugin", "marketplace", "update", marketplace]);
      if (fetched.code !== 0) {
        detail ??= shownOutput(`${fetched.stderr}\n${fetched.stdout}`) || "Claude took too long.";
      }
      const now = yield* Effect.promise(() => checkoutOf(account, marketplace));
      for (const { plugin, version } of installed) {
        const id = `${plugin}@${marketplace}`;
        let outcome: PluginUpdated["claude"] = "failed";
        if (fetched.code === 0) {
          const source = yield* Effect.promise(() => sourceOf(now.folder, plugin));
          if (now.folder !== null && source === null) {
            detail ??= `${plugin} is no longer in ${marketplace}.`;
          } else {
            const updated = yield* claude(account, ["plugin", "update", id, "--scope", "user"]);
            if (updated.code === 0) outcome = "current";
            else {
              detail ??=
                shownOutput(`${updated.stderr}\n${updated.stdout}`) || "Claude took too long.";
            }
            if (outcome === "current" && source !== null) sources.set(plugin, source);
          }
        }
        const after = yield* Effect.promise(() => versionOf(account, id));
        if (outcome === "current" && after !== version) outcome = "updated";
        const earlier = claudeResults.get(plugin);
        // With several accounts, the one that is furthest behind decides what is shown.
        const isWorse =
          earlier === undefined ||
          outcome === "failed" ||
          (outcome === "updated" && earlier.claude === "current");
        if (isWorse) claudeResults.set(plugin, { claude: outcome, version: after ?? null });
      }
    }

    const results: Array<PluginUpdated> = [];
    for (const plugin of wanted) {
      const id = `${plugin}@${marketplace}`;
      const mine = claudeResults.get(plugin) ?? { claude: "missing" as const, version: null };
      const source = sources.get(plugin);
      const millis = yield* Clock.currentTimeMillis;
      const codex = yield* Effect.promise(async (): Promise<PluginUpdated["codex"]> => {
        const copy = await findCodexCopy(home, plugin);
        if (copy === null) return "missing";
        if (source === undefined) return copy.isFolder ? "failed" : "edited";
        return replaceCodexCopy(copy, source, known.get(plugin) ?? new Set(), millis);
      }).pipe(
        Effect.catchDefect((cause) =>
          Effect.logWarning("codex-skill-copies.replace-failed", cause).pipe(
            Effect.as("failed" as const),
          ),
        ),
      );
      if (codex === "failed") {
        detail ??=
          mine.claude === "missing"
            ? `Claude has no ${plugin} here, which Codex's copy is made from.`
            : `Codex's copy of ${plugin} could not be replaced.`;
      }
      if (codex === "updated" && source !== undefined) {
        const digest = yield* Effect.promise(() => digestOrNull(source, "claude"));
        if (digest !== null) yield* rememberWritten(id, digest);
      }
      results.push({ name: plugin, ...mine, codex });
    }
    return { plugins: results, detail };
  });

  return PluginUpdate.of({
    update: Effect.fn("PluginUpdate.update")(function* (input) {
      const updating = yield* updateNow(input).pipe(
        oneAtATime.withPermits(1),
        Effect.forkIn(serverScope),
      );
      return yield* Fiber.join(updating);
    }),
  });
});

export const layer = Layer.effect(PluginUpdate, make);
