import {
  KeybindingRule,
  KeybindingsConfig,
  KeybindingsConfigError,
} from "@t3tools/contracts/keybindings";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { assertFailure } from "@effect/vitest/utils";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SharedKeybindings from "@t3tools/shared/keybindings";
import * as Function from "effect/Function";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as ServerConfig from "./config.ts";
import * as Keybindings from "./keybindings.ts";
import * as ServerSettings from "./serverSettings.ts";

const KeybindingsConfigJson = Schema.fromJsonString(KeybindingsConfig);
const encodeKeybindingsConfigJson = Schema.encodeEffect(KeybindingsConfigJson);
const decodeKeybindingsConfigJson = Schema.decodeUnknownEffect(KeybindingsConfigJson);
const layerKeybindings = () => {
  return Keybindings.layer.pipe(
    Layer.provideMerge(
      Layer.fresh(
        ServerConfig.layerTest(process.cwd(), {
          prefix: "t3code-keybindings-test-",
        }),
      ),
    ),
  );
};

const toDetailResult = <A, R>(effect: Effect.Effect<A, KeybindingsConfigError, R>) =>
  effect.pipe(
    Effect.mapError((error) => error.detail),
    Effect.result,
  );

const writeKeybindingsConfig = (configPath: string, rules: readonly KeybindingRule[]) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const encoded = yield* encodeKeybindingsConfigJson(rules);
    yield* fileSystem.makeDirectory(path.dirname(configPath), { recursive: true });
    yield* fileSystem.writeFileString(configPath, encoded);
  });

const readKeybindingsConfig = (configPath: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const rawConfig = yield* fileSystem.readFileString(configPath);
    return yield* decodeKeybindingsConfigJson(rawConfig);
  });

const setAt = (second: number) => `1970-01-01T00:00:0${second}.000Z`;

const inFile = Effect.fn(function* (command: string) {
  const fs = yield* FileSystem.FileSystem;
  const { keybindingsConfigPath } = yield* ServerConfig.ServerConfig;
  const entries = JSON.parse(yield* fs.readFileString(keybindingsConfigPath)) as ReadonlyArray<{
    key: string;
    command: string;
  }>;
  return entries.filter((entry) => entry.command === command).map(({ key }) => key);
});

/** What this machine has of its own. */
const own = Effect.fn(function* (command: string) {
  const settings = yield* ServerSettings.ServerSettingsService;
  return (yield* settings.getSettings).everywhere[`shortcut.linux.${command}@machine:here`];
});

/** A new service on the same files, as after a restart. */
const startAgain = Effect.gen(function* () {
  const keybindings = yield* Keybindings.Keybindings;
  yield* keybindings.syncDefaultKeybindingsOnStartup;
  yield* keybindings.revalidate;
  return (yield* keybindings.getSnapshot).keybindings;
}).pipe(Effect.provide(Layer.fresh(Keybindings.layerWithPresets)));

const onLinux = Function.flow(
  Effect.provide(
    ServerSettings.layerTest().pipe(
      Layer.provideMerge(
        Layer.fresh(ServerConfig.layerTest(process.cwd(), { prefix: "t3code-keybindings-test-" })),
      ),
    ),
  ),
  Effect.provideService(HostProcess.Platform, "linux"),
);

it.layer(NodeServices.layer)("keybindings", (it) => {
  it.effect("parses shortcuts including plus key", () =>
    Effect.sync(() => {
      assert.deepEqual(SharedKeybindings.parseKeybindingShortcut("mod+j"), {
        key: "j",
        metaKey: false,
        ctrlKey: false,
        shiftKey: false,
        altKey: false,
        modKey: true,
      });
      assert.deepEqual(SharedKeybindings.parseKeybindingShortcut("mod++"), {
        key: "+",
        metaKey: false,
        ctrlKey: false,
        shiftKey: false,
        altKey: false,
        modKey: true,
      });
      assert.deepEqual(SharedKeybindings.parseKeybindingShortcut(" mod + shift + k "), {
        key: "k",
        metaKey: false,
        ctrlKey: false,
        shiftKey: true,
        altKey: false,
        modKey: true,
      });
      assert.strictEqual(SharedKeybindings.parseKeybindingShortcut("mod+space")?.key, " ");
    }),
  );

  it.effect("compiles valid rule with parsed when AST", () =>
    Effect.sync(() => {
      const compiled = SharedKeybindings.compileResolvedKeybindingRule({
        key: "mod+d",
        command: "terminal.split",
        when: "terminalOpen && !terminalFocus",
      });

      assert.deepEqual(compiled, {
        command: "terminal.split",
        shortcut: {
          key: "d",
          metaKey: false,
          ctrlKey: false,
          shiftKey: false,
          altKey: false,
          modKey: true,
        },
        whenAst: {
          type: "and",
          left: { type: "identifier", name: "terminalOpen" },
          right: {
            type: "not",
            node: { type: "identifier", name: "terminalFocus" },
          },
        },
      });
    }),
  );

  it.effect("bootstraps default keybindings when config file is missing", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { keybindingsConfigPath } = yield* ServerConfig.ServerConfig;
      assert.isFalse(yield* fs.exists(keybindingsConfigPath));

      const keybindings = yield* Keybindings.Keybindings;
      yield* keybindings.syncDefaultKeybindingsOnStartup;

      const persisted = yield* readKeybindingsConfig(keybindingsConfigPath);
      assert.deepEqual(persisted, SharedKeybindings.DEFAULT_KEYBINDINGS);
    }).pipe(Effect.provide(layerKeybindings())),
  );

  it.effect("uses defaults in runtime when config is malformed without overriding file", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { keybindingsConfigPath } = yield* ServerConfig.ServerConfig;
      yield* fs.writeFileString(keybindingsConfigPath, "{ not-json");

      const keybindings = yield* Keybindings.Keybindings;
      const configState = yield* keybindings.loadConfigState;

      assert.deepEqual(
        configState.keybindings,
        SharedKeybindings.compileResolvedKeybindingsConfig(SharedKeybindings.DEFAULT_KEYBINDINGS),
      );
      assert.deepEqual(configState.issues, [
        {
          kind: "keybindings.malformed-config",
          message: configState.issues[0]?.message ?? "",
        },
      ]);
      assert.equal(yield* fs.readFileString(keybindingsConfigPath), "{ not-json");
    }).pipe(Effect.provide(layerKeybindings())),
  );

  it.effect("ignores invalid entries in runtime and reports them as issues", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { keybindingsConfigPath } = yield* ServerConfig.ServerConfig;
      yield* fs.writeFileString(
        keybindingsConfigPath,
        JSON.stringify([
          { key: "mod+j", command: "terminal.toggle" },
          { key: "mod+shift+d+o", command: "terminal.new" },
          { key: "mod+x", command: "invalid.command" },
          { key: "mod+", command: "sidebar.toggle" },
          { key: "mod+a+++", command: "sidebar.toggle" },
          { key: "mod+shift k", command: "commandPalette.toggle" },
        ]),
      );

      const keybindings = yield* Keybindings.Keybindings;
      const configState = yield* keybindings.loadConfigState;

      assert.isTrue(configState.keybindings.some((entry) => entry.command === "terminal.toggle"));
      assert.isFalse(
        configState.keybindings.some((entry) => String(entry.command) === "invalid.command"),
      );
      assert.deepEqual(configState.issues, [
        {
          kind: "keybindings.invalid-entry",
          index: 1,
          message: configState.issues[0]?.message ?? "",
        },
        {
          kind: "keybindings.invalid-entry",
          index: 2,
          message: configState.issues[1]?.message ?? "",
        },
        {
          kind: "keybindings.invalid-entry",
          index: 3,
          message: configState.issues[2]?.message ?? "",
        },
        {
          kind: "keybindings.invalid-entry",
          index: 4,
          message: configState.issues[3]?.message ?? "",
        },
        {
          kind: "keybindings.invalid-entry",
          index: 5,
          message: configState.issues[4]?.message ?? "",
        },
      ]);
      assert.deepEqual(
        configState.keybindings
          .filter((entry) => entry.command === "commandPalette.toggle")
          .map((entry) => entry.shortcut.key),
        ["k"],
      );
    }).pipe(Effect.provide(layerKeybindings())),
  );

  it.effect(
    "upserts missing default keybindings on startup without overriding existing command rules",
    () =>
      Effect.gen(function* () {
        const { keybindingsConfigPath } = yield* ServerConfig.ServerConfig;
        yield* writeKeybindingsConfig(keybindingsConfigPath, [
          { key: "mod+shift+y", command: "terminal.toggle" },
          { key: "mod+shift+r", command: "script.run-tests.run" },
          { key: "mod+shift+b", command: "script.custom-panel.run" },
          {
            key: "mod+shift+b",
            command: "script.custom-composer.run",
            when: "composerFocus",
          },
        ]);

        const keybindings = yield* Keybindings.Keybindings;
        yield* keybindings.syncDefaultKeybindingsOnStartup;

        const persisted = yield* readKeybindingsConfig(keybindingsConfigPath);
        const byCommand = new Map(persisted.map((entry) => [entry.command, entry]));

        const persistedToggle = byCommand.get("terminal.toggle");
        assert.isNotNull(persistedToggle);
        assert.equal(persistedToggle?.key, "mod+shift+y");
        assert.isFalse(
          persisted.some((entry) => entry.command === "terminal.toggle" && entry.key === "mod+j"),
        );

        for (const defaultRule of SharedKeybindings.DEFAULT_KEYBINDINGS) {
          assert.isTrue(byCommand.has(defaultRule.command), `expected ${defaultRule.command}`);
        }
        assert.isTrue(byCommand.has("script.run-tests.run"));

        const configState = yield* keybindings.loadConfigState;
        assert.deepEqual(
          configState.keybindings
            .filter((entry) => entry.shortcut.key === "b" && entry.shortcut.shiftKey)
            .map((entry) => entry.command),
          ["threadPanel.toggle", "script.custom-panel.run", "script.custom-composer.run"],
        );
      }).pipe(Effect.provide(layerKeybindings())),
  );

  it.effect("moves the saved Ctrl+Tab defaults to sidebar order only once", () =>
    Effect.gen(function* () {
      const { keybindingsConfigPath } = yield* ServerConfig.ServerConfig;
      const recent = { key: "ctrl+tab", command: "thread.recent.next", when: "isDesktop" } as const;
      const custom = { key: "ctrl+j", command: "thread.recent.next" } as const;
      yield* writeKeybindingsConfig(keybindingsConfigPath, [
        { key: "mod+shift+]", command: "thread.next" },
        { key: "mod+shift+[", command: "thread.previous" },
        recent,
        { key: "ctrl+shift+tab", command: "thread.previous", when: "isDesktop" },
        {
          key: "ctrl+tab",
          command: "chatPane.nextRecentTab",
          when: "vscodeLayout && !terminalFocus",
        },
        custom,
      ]);

      const keybindings = yield* Keybindings.Keybindings;
      yield* keybindings.syncDefaultKeybindingsOnStartup;
      const persisted = yield* readKeybindingsConfig(keybindingsConfigPath);
      assert.deepEqual(
        persisted.filter((rule) => rule.key.endsWith("+tab")),
        [
          { key: "ctrl+shift+tab", command: "chatPane.previousRecentTab", when: "vscodeLayout" },
          { key: "ctrl+tab", command: "thread.next", when: "isDesktop && !vscodeLayout" },
          {
            key: "ctrl+shift+tab",
            command: "thread.previous",
            when: "isDesktop && !vscodeLayout",
          },
          { key: "ctrl+tab", command: "chatPane.nextRecentTab", when: "vscodeLayout" },
        ],
      );
      assert.deepEqual(
        persisted.filter((rule) => rule.command === "thread.recent.next"),
        [custom],
      );

      // A user can opt back into recent threads after upgrading.
      yield* keybindings.upsertKeybindingRule({
        ...recent,
        replace: { ...recent, command: "thread.next" },
      });
      yield* keybindings.syncDefaultKeybindingsOnStartup;
      assert.deepEqual((yield* readKeybindingsConfig(keybindingsConfigPath)).at(-1), recent);
    }).pipe(Effect.provide(layerKeybindings())),
  );

  it.effect("keeps Ctrl+Tab on threads for someone who moved the layout's tab shortcut", () =>
    Effect.gen(function* () {
      const { keybindingsConfigPath } = yield* ServerConfig.ServerConfig;
      const threads = { key: "ctrl+tab", command: "thread.next", when: "isDesktop" } as const;
      yield* writeKeybindingsConfig(keybindingsConfigPath, [
        threads,
        { key: "ctrl+j", command: "chatPane.nextRecentTab", when: "vscodeLayout" },
      ]);

      const keybindings = yield* Keybindings.Keybindings;
      yield* keybindings.syncDefaultKeybindingsOnStartup;
      assert.deepEqual(
        (yield* readKeybindingsConfig(keybindingsConfigPath)).filter(
          (rule) => rule.key === "ctrl+tab",
        ),
        [threads],
      );
    }).pipe(Effect.provide(layerKeybindings())),
  );

  it.effect("adds Ctrl+Tab to stable configs that already recorded the first migrations", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { keybindingsConfigPath } = yield* ServerConfig.ServerConfig;
      const saved: readonly KeybindingRule[] = [
        { key: "mod+shift+[", command: "thread.previous" },
        { key: "mod+shift+]", command: "thread.next" },
      ];
      const keybindings = yield* Keybindings.Keybindings;
      const tabRulesAfterSync = Effect.gen(function* () {
        yield* keybindings.syncDefaultKeybindingsOnStartup;
        const persisted = yield* readKeybindingsConfig(keybindingsConfigPath);
        return persisted.filter(
          (rule) => rule.key.endsWith("+tab") && rule.command.startsWith("thread."),
        );
      });
      const tabRulesAfterUpgrade = Effect.fnUntraced(function* (rules: readonly KeybindingRule[]) {
        yield* writeKeybindingsConfig(keybindingsConfigPath, rules);
        yield* fileSystem.writeFileString(
          path.join(path.dirname(keybindingsConfigPath), "keybindings-migrations"),
          "thread.next:ctrl+tab\nthread.previous:ctrl+shift+tab\n",
        );
        return yield* tabRulesAfterSync;
      });
      assert.deepEqual(yield* tabRulesAfterUpgrade(saved), [
        { key: "ctrl+tab", command: "thread.next", when: "isDesktop && !vscodeLayout" },
        { key: "ctrl+shift+tab", command: "thread.previous", when: "isDesktop && !vscodeLayout" },
      ]);

      // Deleting them afterwards sticks.
      yield* writeKeybindingsConfig(keybindingsConfigPath, saved);
      assert.deepEqual(yield* tabRulesAfterSync, []);

      // A condition the user narrowed is not widened by a second rule.
      const narrowed: readonly KeybindingRule[] = [
        {
          key: "ctrl+tab",
          command: "thread.next",
          when: "isDesktop && !vscodeLayout && !terminalFocus",
        },
        {
          key: "ctrl+shift+tab",
          command: "thread.previous",
          when: "isDesktop && !vscodeLayout && !terminalFocus",
        },
      ];
      assert.deepEqual(yield* tabRulesAfterUpgrade([...saved, ...narrowed]), narrowed);

      // A direction the user moved to another key keeps only that key.
      const remapped: KeybindingRule = { key: "ctrl+alt+y", command: "thread.next" };
      assert.deepEqual(yield* tabRulesAfterUpgrade([...saved, remapped]), [
        { key: "ctrl+shift+tab", command: "thread.previous", when: "isDesktop && !vscodeLayout" },
      ]);
    }).pipe(Effect.provide(layerKeybindings())),
  );

  it.effect("moves configs saved with Cmd+Shift+3/4 usage shortcuts to the macOS ones", () =>
    Effect.gen(function* () {
      const { keybindingsConfigPath } = yield* ServerConfig.ServerConfig;
      yield* writeKeybindingsConfig(keybindingsConfigPath, [
        { key: "mod+shift+3", command: "usage.period.month", when: "usagePageOpen" },
        { key: "mod+shift+4", command: "usage.period.quarter", when: "usagePageOpen" },
      ]);

      const keybindings = yield* Keybindings.Keybindings;
      yield* keybindings.syncDefaultKeybindingsOnStartup;

      const persisted = yield* readKeybindingsConfig(keybindingsConfigPath);
      const usageRules = persisted.filter(
        (entry) =>
          entry.command === "usage.period.month" || entry.command === "usage.period.quarter",
      );
      assert.deepEqual(usageRules, [
        { key: "mod+alt+3", command: "usage.period.month", when: "usagePageOpen && isMac" },
        { key: "mod+alt+4", command: "usage.period.quarter", when: "usagePageOpen && isMac" },
        { key: "mod+shift+3", command: "usage.period.month", when: "usagePageOpen && !isMac" },
        { key: "mod+shift+4", command: "usage.period.quarter", when: "usagePageOpen && !isMac" },
      ]);
    }).pipe(Effect.provide(layerKeybindings())),
  );

  it.effect("skips conflicting default keybindings on startup and logs a detailed warning", () => {
    const messages: string[] = [];
    const logger = Logger.make(({ message }) => {
      messages.push(String(message));
    });

    return Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { keybindingsConfigPath } = yield* ServerConfig.ServerConfig;
      const custom = { key: "mod+j", command: "script.custom-action.run", note: "mine" };
      yield* fs.writeFileString(keybindingsConfigPath, JSON.stringify([custom]));

      const keybindings = yield* Keybindings.Keybindings;
      yield* keybindings.syncDefaultKeybindingsOnStartup;

      const persisted = yield* readKeybindingsConfig(keybindingsConfigPath);
      assert.isFalse(persisted.some((entry) => entry.command === "terminal.toggle"));
      assert.isTrue(persisted.some((entry) => entry.command === "script.custom-action.run"));
      assert.deepEqual(JSON.parse(yield* fs.readFileString(keybindingsConfigPath)).at(-1), custom);

      assert.isTrue(
        messages.some((message) =>
          message.includes("skipping default keybinding due to shortcut conflict"),
        ),
      );
    }).pipe(
      Effect.provide(
        Layer.mergeAll(layerKeybindings(), Logger.layer([logger], { mergeWithExisting: false })),
      ),
    );
  });

  it.effect("appends additional custom keybindings for the same command", () =>
    Effect.gen(function* () {
      const { keybindingsConfigPath } = yield* ServerConfig.ServerConfig;
      yield* writeKeybindingsConfig(keybindingsConfigPath, [
        { key: "mod+r", command: "script.run-tests.run" },
      ]);
      const keybindings = yield* Keybindings.Keybindings;
      yield* keybindings.upsertKeybindingRule({
        key: "mod+shift+r",
        command: "script.run-tests.run",
      });

      const persisted = yield* readKeybindingsConfig(keybindingsConfigPath);
      const persistedView = persisted.map(({ key, command }) => ({ key, command }));
      assert.deepEqual(persistedView, [
        { key: "mod+r", command: "script.run-tests.run" },
        { key: "mod+shift+r", command: "script.run-tests.run" },
      ]);
    }).pipe(Effect.provide(layerKeybindings())),
  );

  it.effect("replaces only the targeted custom keybinding", () =>
    Effect.gen(function* () {
      const { keybindingsConfigPath } = yield* ServerConfig.ServerConfig;
      yield* writeKeybindingsConfig(keybindingsConfigPath, [
        { key: "mod+r", command: "script.run-tests.run" },
        { key: "mod+shift+r", command: "script.run-tests.run" },
      ]);
      const keybindings = yield* Keybindings.Keybindings;
      yield* keybindings.upsertKeybindingRule({
        key: "mod+alt+r",
        command: "script.run-tests.run",
        replace: { key: "mod+r", command: "script.run-tests.run" },
      });

      const persisted = yield* readKeybindingsConfig(keybindingsConfigPath);
      const persistedView = persisted.map(({ key, command }) => ({ key, command }));
      assert.deepEqual(persistedView, [
        { key: "mod+shift+r", command: "script.run-tests.run" },
        { key: "mod+alt+r", command: "script.run-tests.run" },
      ]);
    }).pipe(Effect.provide(layerKeybindings())),
  );

  it.effect("removes only the targeted custom keybinding", () =>
    Effect.gen(function* () {
      const { keybindingsConfigPath } = yield* ServerConfig.ServerConfig;
      yield* writeKeybindingsConfig(keybindingsConfigPath, [
        { key: "mod+r", command: "script.run-tests.run" },
        { key: "mod+shift+r", command: "script.run-tests.run" },
      ]);
      const keybindings = yield* Keybindings.Keybindings;
      yield* keybindings.removeKeybindingRule({
        key: "mod+r",
        command: "script.run-tests.run",
      });

      const persisted = yield* readKeybindingsConfig(keybindingsConfigPath);
      const persistedView = persisted.map(({ key, command }) => ({ key, command }));
      assert.deepEqual(persistedView, [{ key: "mod+shift+r", command: "script.run-tests.run" }]);
    }).pipe(Effect.provide(layerKeybindings())),
  );

  it.effect("preserves sibling shortcuts when editing an inherited shortcut", () =>
    Effect.gen(function* () {
      const { keybindingsConfigPath } = yield* ServerConfig.ServerConfig;
      const keybindings = yield* Keybindings.Keybindings;
      const target = { key: "mod+shift+o", command: "chat.new", when: "!terminalFocus" } as const;
      const sibling = { ...target, key: "mod+n" };
      const unrelated = { ...sibling, command: "threadPanel.toggle" } as const;
      yield* writeKeybindingsConfig(keybindingsConfigPath, [unrelated]);

      const replacement = { ...target, key: "f8" };
      const saved = yield* keybindings.upsertKeybindingRule({
        ...replacement,
        replace: { ...target, key: "Shift+Mod+O", when: "!(terminalFocus)" },
      });
      const relevant = (rule: (typeof saved.keybindings)[number]) =>
        rule.command === target.command || rule.command === unrelated.command;
      const expected = SharedKeybindings.compileResolvedKeybindingsConfig([
        sibling,
        unrelated,
        replacement,
      ]);
      assert.deepEqual(saved.keybindings.filter(relevant), expected);

      yield* keybindings.syncDefaultKeybindingsOnStartup;
      const snapshot = yield* keybindings.getSnapshot;
      assert.deepEqual(snapshot.keybindings.filter(relevant), expected);
    }).pipe(Effect.provide(layerKeybindings())),
  );

  it.effect("preserves sibling shortcuts when replacing a shortcut this config lacks", () =>
    Effect.gen(function* () {
      const { keybindingsConfigPath } = yield* ServerConfig.ServerConfig;
      const keybindings = yield* Keybindings.Keybindings;
      const reset = { key: "mod+shift+o", command: "chat.new", when: "!terminalFocus" } as const;
      const sibling = { ...reset, key: "mod+n" };
      yield* writeKeybindingsConfig(keybindingsConfigPath, []);

      const saved = yield* keybindings.upsertKeybindingRule({
        ...reset,
        replace: { ...reset, key: "f8" },
      });
      assert.deepEqual(
        saved.keybindings.filter((rule) => rule.command === reset.command),
        SharedKeybindings.compileResolvedKeybindingsConfig([sibling, reset]),
      );
    }).pipe(Effect.provide(layerKeybindings())),
  );

  it.effect("preserves sibling shortcuts when adding to an inherited command", () =>
    Effect.gen(function* () {
      const { keybindingsConfigPath } = yield* ServerConfig.ServerConfig;
      const keybindings = yield* Keybindings.Keybindings;
      yield* writeKeybindingsConfig(keybindingsConfigPath, []);

      const added = { key: "f9", command: "chat.new" } as const;
      const saved = yield* keybindings.upsertKeybindingRule(added);
      assert.deepEqual(
        saved.keybindings.filter((rule) => rule.command === added.command),
        SharedKeybindings.compileResolvedKeybindingsConfig([
          { key: "mod+n", command: added.command, when: "!terminalFocus" },
          { key: "mod+shift+o", command: added.command, when: "!terminalFocus" },
          added,
        ]),
      );
    }).pipe(Effect.provide(layerKeybindings())),
  );

  it.effect("unassigns a shortcut without restoring it on startup and can reassign it", () =>
    Effect.gen(function* () {
      const { keybindingsConfigPath } = yield* ServerConfig.ServerConfig;
      yield* writeKeybindingsConfig(keybindingsConfigPath, []);
      const keybindings = yield* Keybindings.Keybindings;
      const target = SharedKeybindings.DEFAULT_KEYBINDINGS.find(
        (rule) => rule.command === "composer.sendBackground",
      )!;
      const siblings = SharedKeybindings.DEFAULT_KEYBINDINGS.filter(
        (rule) => rule.command === target.command && rule !== target,
      );
      const removed = yield* keybindings.upsertKeybindingRule({
        ...target,
        when: "false",
        replace: target,
      });
      const expected = SharedKeybindings.compileResolvedKeybindingsConfig([
        ...siblings,
        { ...target, when: "false" },
      ]);
      assert.deepEqual(
        removed.keybindings.filter((rule) => rule.command === target.command),
        expected,
      );
      yield* keybindings.syncDefaultKeybindingsOnStartup;
      const snapshot = yield* keybindings.getSnapshot;
      assert.deepEqual(
        snapshot.keybindings.filter((rule) => rule.command === target.command),
        expected,
      );
      const restored = yield* keybindings.upsertKeybindingRule({
        ...target,
        replace: { ...target, when: "false" },
      });
      assert.deepEqual(
        restored.keybindings.filter((rule) => rule.command === target.command),
        SharedKeybindings.compileResolvedKeybindingsConfig([...siblings, target]),
      );
    }).pipe(Effect.provide(layerKeybindings())),
  );

  it.effect("starts from VS Code's shortcuts and keeps the user's changes across presets", () =>
    Effect.gen(function* () {
      const keybindings = yield* Keybindings.Keybindings;
      const settings = yield* ServerSettings.ServerSettingsService;
      const { keybindingsConfigPath } = yield* ServerConfig.ServerConfig;
      yield* keybindings.syncDefaultKeybindingsOnStartup;
      const keysOf = (command: string) =>
        Effect.gen(function* () {
          yield* keybindings.revalidate;
          const { keybindings: resolved } = yield* keybindings.getSnapshot;
          return resolved
            .filter((rule) => rule.command === command)
            .map(({ shortcut, whenAst }) => {
              const off = whenAst?.type === "identifier" && whenAst.name === "false";
              const { modKey, ctrlKey, shiftKey, key } = shortcut;
              return off
                ? "off"
                : [modKey && "mod", ctrlKey && "ctrl", shiftKey && "shift", key]
                    .filter(Boolean)
                    .join("+");
            });
        });
      assert.deepEqual(yield* keysOf("terminal.toggle"), ["mod+j", "ctrl+`"]);
      assert.deepEqual(yield* keysOf("thread.pin"), ["off"]);

      // T3 Code's own default, chosen over the preset.
      const pin = { key: "mod+shift+p", command: "thread.pin", when: "!terminalFocus" } as const;
      yield* keybindings.upsertKeybindingRule({
        ...pin,
        replace: { key: "mod+shift+p", command: "thread.pin", when: "false" },
      });
      yield* keybindings.upsertKeybindingRule({
        key: "f7",
        command: "terminal.toggle",
        replace: { key: "ctrl+`", command: "terminal.toggle" },
      });
      assert.deepEqual(yield* keysOf("thread.pin"), ["mod+shift+p"]);
      assert.deepEqual(yield* keysOf("terminal.toggle"), ["mod+j", "f7"]);
      // Starting again must not write the defaults back over them.
      yield* keybindings.syncDefaultKeybindingsOnStartup;
      yield* settings.updateSettings({ keybindingPreset: "t3" });
      assert.deepEqual(yield* keysOf("terminal.toggle"), ["mod+j", "f7"]);
      assert.deepEqual(yield* keysOf("commandPalette.toggle"), ["mod+k"]);

      // Back at the preset's keys, a command follows the preset again.
      yield* settings.updateSettings({ keybindingPreset: "vscode" });
      yield* keybindings.upsertKeybindingRule({
        key: "ctrl+`",
        command: "terminal.toggle",
        replace: { key: "f7", command: "terminal.toggle" },
      });
      const saved = yield* readKeybindingsConfig(keybindingsConfigPath);
      assert.isFalse(saved.some(({ command }) => command === "terminal.toggle"));
      yield* settings.updateSettings({ keybindingPreset: "t3" });
      assert.deepEqual(yield* keysOf("terminal.toggle"), ["mod+j"]);
      assert.deepEqual(yield* keysOf("thread.pin"), ["mod+shift+p"]);
    }).pipe(
      Effect.provide(
        Keybindings.layerWithPresets.pipe(
          Layer.provideMerge(ServerSettings.layerTest()),
          Layer.provideMerge(
            Layer.fresh(
              ServerConfig.layerTest(process.cwd(), { prefix: "t3code-keybindings-test-" }),
            ),
          ),
        ),
      ),
    ),
  );

  it.effect("shares shortcuts with this system's machines and never loses the file's own", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const settings = yield* ServerSettings.ServerSettingsService;
      const { keybindingsConfigPath, environmentIdPath } = yield* ServerConfig.ServerConfig;
      yield* fs.writeFileString(environmentIdPath, "here\n");
      const newer = { key: "f2", command: "a.newer.command" };
      const mine = { key: "alt+m", command: "chat.new" };
      const pin = { key: "cmd+shift+p", command: "thread.pin", when: "!terminalFocus&&isLinux" };
      const write = (entries: ReadonlyArray<object>) =>
        fs.writeFileString(keybindingsConfigPath, JSON.stringify(entries));
      yield* write([newer, mine, pin]);
      yield* settings.updateSettings({
        everywhere: {
          "shortcut.linux.chat.new": { value: [{ key: "f6" }], setAt: setAt(0), base: null },
          "shortcut.linux.thread.pin": {
            value: [{ key: "f7" }],
            setAt: setAt(0),
            // What this machine has too, spelled another way.
            base: [{ key: "meta+shift+p", when: "(!(terminalFocus) && isLinux)" }],
          },
          "shortcut.linux.terminal.toggle": { value: [{ key: "f8" }], setAt: setAt(0), base: null },
          "shortcut.windows.diff.toggle": { value: [{ key: "f9" }], setAt: setAt(0), base: null },
        },
      });
      yield* startAgain;
      assert.deepEqual(yield* inFile("chat.new"), ["alt+m"]);
      assert.deepEqual((yield* own("chat.new"))?.value, [{ key: "alt+m" }]);
      assert.deepEqual(yield* inFile("thread.pin"), ["f7"]);
      assert.deepEqual(yield* inFile("terminal.toggle"), ["f8"]);
      assert.notInclude(yield* inFile("diff.toggle"), "f9");
      assert.deepEqual(yield* inFile(newer.command), ["f2"]);

      // Edited by hand while T3 Code was closed.
      yield* write([newer, { key: "f4", command: "thread.pin" }]);
      yield* startAgain;
      assert.deepEqual((yield* own("thread.pin"))?.value, [{ key: "f4" }]);
      yield* settings.updateSettings({
        everywhere: {
          "shortcut.linux.thread.pin": { value: [{ key: "f10" }], setAt: setAt(5) },
          "shortcut.linux.chat.new": { value: [{ key: "f11" }], setAt: setAt(5) },
          "shortcut.linux.chat.new@machine:here": { setAt: setAt(5) },
        },
      });
      yield* startAgain;
      assert.deepEqual(yield* inFile("thread.pin"), ["f4"]);
      // "The same as everywhere" again.
      assert.deepEqual(yield* inFile("chat.new"), ["f11"]);
      assert.deepEqual(yield* inFile(newer.command), ["f2"]);
    }).pipe(onLinux),
  );

  it.effect("resets a shortcut changed in rev.3 to what an untouched file gives, per preset", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const settings = yield* ServerSettings.ServerSettingsService;
      const { keybindingsConfigPath, environmentIdPath } = yield* ServerConfig.ServerConfig;
      yield* fs.writeFileString(environmentIdPath, "here\n");
      // Needs a key of the preset, and keeps it.
      const mine = { key: "ctrl+`", command: "chat.new" } as const;
      const untouched = [...SharedKeybindings.DEFAULT_KEYBINDINGS, mine];
      const rulesWith = (file: ReadonlyArray<KeybindingRule>) =>
        Effect.gen(function* () {
          yield* writeKeybindingsConfig(keybindingsConfigPath, file);
          return yield* startAgain;
        });
      yield* settings.updateSettings({
        keybindingProfiles: {
          linux: [
            { key: "f3", command: "terminal.toggle" },
            { key: "ctrl+`", command: "terminal.toggle" },
          ],
        },
      });
      // One without a condition, and one that shares its key with other defaults.
      for (const command of ["terminal.toggle", "terminal.next"] as const) {
        const changed = { key: "ctrl+alt+t", command };
        for (const keybindingPreset of ["vscode", "t3", "profile"] as const) {
          yield* settings.updateSettings({ keybindingPreset, everywhere: {} });
          const expected = yield* rulesWith(untouched);
          yield* fs.remove(keybindingsConfigPath.replace(".json", "-everywhere.json"), {
            force: true,
          });
          const setting = `shortcut.linux.${command}`;
          yield* settings.updateSettings({
            everywhere: {
              [setting]: { value: null, setAt: setAt(0), base: [{ key: "ctrl+alt+t" }] },
            },
          });
          const file = [...untouched.filter((rule) => rule.command !== command), changed];
          assert.deepEqual(yield* rulesWith(file), expected);
        }
      }
    }).pipe(onLinux),
  );

  it.effect("does not take an update of the file by T3 Code for the user's edit", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const settings = yield* ServerSettings.ServerSettingsService;
      const { environmentIdPath } = yield* ServerConfig.ServerConfig;
      yield* fs.writeFileString(environmentIdPath, "here\n");
      const old = { key: "mod+shift+3", when: "usagePageOpen" };
      yield* settings.updateSettings({
        everywhere: {
          "shortcut.linux.usage.period.month": { value: [old], setAt: setAt(0), base: null },
        },
      });
      // The first start also moves the old Mac key.
      yield* startAgain;
      yield* startAgain;
      assert.sameMembers(yield* inFile("usage.period.month"), ["mod+alt+3", "mod+shift+3"]);
      assert.isUndefined(yield* own("usage.period.month"));
    }).pipe(onLinux),
  );

  it.effect("keeps entries it cannot decode when editing other keybindings", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { keybindingsConfigPath } = yield* ServerConfig.ServerConfig;
      const futureCommand = { key: "mod+shift+k", command: "command.from-a-newer-build" };
      const badShortcut = { key: "mod+shift+d+o", command: "terminal.new" };
      yield* fs.writeFileString(
        keybindingsConfigPath,
        JSON.stringify([
          { key: "mod+r", command: "script.run-tests.run", note: "mine" },
          futureCommand,
          badShortcut,
        ]),
      );
      const keybindings = yield* Keybindings.Keybindings;
      const persisted = Effect.map(fs.readFileString(keybindingsConfigPath), JSON.parse);

      const saved = yield* keybindings.upsertKeybindingRule({
        key: "mod+shift+r",
        command: "script.run-tests.run",
      });
      assert.equal(saved.issues.length, 2);
      assert.deepEqual(yield* persisted, [
        { key: "mod+r", command: "script.run-tests.run", note: "mine" },
        futureCommand,
        badShortcut,
        { key: "mod+shift+r", command: "script.run-tests.run" },
      ]);

      const removed = yield* keybindings.removeKeybindingRule({
        key: "mod+r",
        command: "script.run-tests.run",
      });
      assert.deepEqual(yield* persisted, [
        futureCommand,
        badShortcut,
        { key: "mod+shift+r", command: "script.run-tests.run" },
      ]);
      const { issues } = yield* keybindings.loadConfigState;
      assert.deepEqual(removed.issues, issues);
      assert.deepEqual(
        issues.map((issue) => issue.kind === "keybindings.invalid-entry" && issue.index),
        [0, 1],
      );
    }).pipe(Effect.provide(layerKeybindings())),
  );

  it.effect("refuses to overwrite malformed keybindings config", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { keybindingsConfigPath } = yield* ServerConfig.ServerConfig;
      yield* fs.writeFileString(keybindingsConfigPath, "{ not-json");

      const result = yield* Effect.gen(function* () {
        const keybindings = yield* Keybindings.Keybindings;
        return yield* keybindings.upsertKeybindingRule({
          key: "mod+shift+r",
          command: "script.run-tests.run",
        });
      }).pipe(toDetailResult);
      assertFailure(result, "expected JSON array");

      const persistedRaw = yield* fs.readFileString(keybindingsConfigPath);
      assert.equal(persistedRaw, "{ not-json");
    }).pipe(Effect.provide(layerKeybindings())),
  );
});
