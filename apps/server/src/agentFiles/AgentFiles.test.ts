import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as KnownWorkspaces from "../workspace/KnownWorkspaces.ts";
import * as WorkspaceEntries from "../workspace/WorkspaceEntries.ts";
import * as WorkspaceFileSystem from "../workspace/WorkspaceFileSystem.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import * as AgentFiles from "./AgentFiles.ts";

const withHome = <A, E>(
  test: (tools: {
    readonly home: string;
    readonly agentFiles: AgentFiles.AgentFiles["Service"];
    readonly put: (file: string, contents: string) => Effect.Effect<void>;
    readonly link: (target: string, file: string) => Effect.Effect<void>;
    readonly text: (file: string) => Effect.Effect<string>;
  }) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const home = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "agent-files-" }));
    const at = (file: string) => path.join(home, file);
    const parent = (file: string) => fs.makeDirectory(path.dirname(at(file)), { recursive: true });
    const layer = AgentFiles.layer.pipe(
      Layer.provide(
        WorkspaceFileSystem.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              WorkspacePaths.layer,
              WorkspaceEntries.layer.pipe(Layer.provide(WorkspacePaths.layer)),
              Layer.succeed(
                KnownWorkspaces.KnownWorkspaces,
                KnownWorkspaces.KnownWorkspaces.of({
                  contains: () => Effect.succeed(false),
                  assertContains: (cwd) =>
                    Effect.fail(new KnownWorkspaces.UnknownWorkspaceError({ cwd })),
                }),
              ),
            ),
          ),
        ),
      ),
      Layer.provide(
        ServerSettings.layerTest({
          providerInstances: Object.fromEntries(
            ["claudeAgent", "codex", "antigravity", "muse"].map((driver) => [
              ProviderInstanceId.make(driver),
              { driver: ProviderDriverKind.make(driver), enabled: true },
            ]),
          ),
        }),
      ),
      Layer.provide(ServerConfig.layerTest(home, at("t3"))),
    );
    return yield* Effect.gen(function* () {
      return yield* test({
        home,
        agentFiles: yield* AgentFiles.AgentFiles,
        put: (file, contents) =>
          parent(file).pipe(Effect.andThen(fs.writeFileString(at(file), contents)), Effect.orDie),
        link: (target, file) =>
          parent(file).pipe(Effect.andThen(fs.symlink(at(target), at(file))), Effect.orDie),
        text: (file) => fs.readFileString(at(file)).pipe(Effect.orDie),
      });
    }).pipe(
      Effect.provide(layer),
      Effect.provideService(HostProcess.HomeDirectory, home),
      Effect.provideService(HostProcess.Environment, {}),
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

const failureOf = <A>(effect: Effect.Effect<A, { readonly failure: string }>) =>
  effect.pipe(
    Effect.as("allowed"),
    Effect.catch((error) => Effect.succeed(error.failure)),
  );

const SKILL = "---\nname: notes\ndescription: Notes\n---\n";

it.effect("reaches only known folders, by name and through links", () =>
  withHome(({ home, agentFiles, put, link, text }) =>
    Effect.gen(function* () {
      yield* put(".claude/skills/notes/SKILL.md", SKILL);
      yield* put(".claude/skills/notes/.git/config", "[core]");
      yield* put(".claude/settings.json", "{}");
      yield* put(".ssh/id_rsa", "secret");
      yield* put(".agents/AGENTS.md", "shared");
      yield* put(".codex/auth.json", "token");
      yield* link(".ssh/id_rsa", ".claude/skills/notes/key");
      yield* link(".ssh", ".claude/skills/keys");
      yield* link(".ssh/missing", ".claude/skills/notes/dangling");
      yield* link(".agents/AGENTS.md", ".codex/AGENTS.md");
      yield* link(".codex/auth.json", ".gemini/GEMINI.md");

      for (const file of [
        ".ssh/id_rsa",
        ".claude/settings.json",
        ".codex/auth.json",
        ".agents/AGENTS.md",
        ".claude/skills/../settings.json",
        ".claude/skills/notes/key",
        ".claude/skills/notes/dangling",
        ".claude/skills/notes/.git/config",
        ".claude/skills/keys/id_rsa",
        ".claude/skills/keys/new",
        ".gemini/GEMINI.md",
      ]) {
        const path = `${home}/${file}`;
        assert.strictEqual(yield* failureOf(agentFiles.read({ path })), "outside", file);
        for (const previousContents of [null, "secret"]) {
          const write = agentFiles.write({ path, contents: "x", previousContents });
          assert.strictEqual(yield* failureOf(write), "outside", file);
        }
      }
      assert.strictEqual(yield* text(".ssh/id_rsa"), "secret");

      const shared = { path: `${home}/.codex/AGENTS.md` };
      assert.strictEqual((yield* agentFiles.read(shared)).contents, "shared");
      yield* agentFiles.write({ ...shared, contents: "new", previousContents: "shared" });
      assert.strictEqual(yield* text(".agents/AGENTS.md"), "new");
    }),
  ),
);

it.effect("keeps a file that changed on disk, and never creates over one", () =>
  withHome(({ home, agentFiles, put, text }) =>
    Effect.gen(function* () {
      const path = `${home}/.config/muse/AGENTS.md`;
      assert.deepInclude(yield* agentFiles.read({ path }), { exists: false, editable: true });
      yield* agentFiles.write({ path, contents: "first", previousContents: null });
      yield* put(".config/muse/AGENTS.md", "theirs");
      const save = (previousContents: string | null) =>
        failureOf(agentFiles.write({ path, contents: "mine", previousContents }));
      assert.strictEqual(yield* save("first"), "changed_on_disk");
      assert.strictEqual(yield* save(null), "already_exists");
      assert.strictEqual(yield* text(".config/muse/AGENTS.md"), "theirs");
    }),
  ),
);

it.effect("keeps installed plugins read-only until their working copy is linked", () =>
  withHome(({ home, agentFiles, put }) =>
    Effect.gen(function* () {
      const installed = `.claude/plugins/cache/tools/writer/1.0.0`;
      yield* put(`${installed}/skills/notes/SKILL.md`, SKILL);
      yield* put("private/file", "secret");
      yield* put(
        ".claude/plugins/installed_plugins.json",
        JSON.stringify({
          plugins: {
            "writer@tools": [{ scope: "user", installPath: `${home}/${installed}` }],
            "escape@tools": [{ scope: "user", installPath: `${home}/private` }],
          },
        }),
      );
      yield* put(
        "code/tools/.claude-plugin/marketplace.json",
        JSON.stringify({
          name: "tools",
          plugins: [
            { name: "writer", source: "./plugins/writer" },
            { name: "escape", source: "../../private" },
          ],
        }),
      );
      yield* put("code/tools/plugins/writer/skills/notes/SKILL.md", SKILL);

      const [before] = (yield* agentFiles.skills).repositories;
      assert.deepInclude(before, { name: "tools", editable: false, linked: false });
      assert.deepStrictEqual(
        before?.folders.map(({ name, entries }) => ({ name, paths: entries.map((e) => e.path) })),
        [{ name: "writer", paths: ["skills", "skills/notes", "skills/notes/SKILL.md"] }],
      );
      const copy = { path: `${home}/${installed}/skills/notes/SKILL.md` };
      assert.strictEqual((yield* agentFiles.read(copy)).editable, false);
      assert.strictEqual(
        yield* failureOf(agentFiles.write({ ...copy, contents: "x", previousContents: SKILL })),
        "read_only",
      );

      const link = (folder: string) => failureOf(agentFiles.linkRepository({ folder }));
      assert.strictEqual(yield* link("~"), "not_allowed");
      assert.strictEqual(yield* link(`~/${installed}`), "not_allowed");
      assert.strictEqual(yield* link("~/private"), "no_skills");
      assert.strictEqual(yield* link("~/code/tools"), "allowed");
      const after = (yield* agentFiles.skills).repositories;
      assert.lengthOf(after, 1);
      assert.deepInclude(after[0], { editable: true, linked: true, usedFromCopy: true });
      assert.deepStrictEqual(
        after[0]?.folders.map(({ name }) => name),
        ["writer"],
      );
      const source = `${home}/code/tools/plugins/writer/skills/notes/SKILL.md`;
      yield* agentFiles.write({ path: source, contents: "x", previousContents: SKILL });

      yield* agentFiles.unlinkRepository({ folder: `${home}/code/tools` });
      assert.strictEqual(yield* failureOf(agentFiles.read({ path: source })), "outside");
    }),
  ),
);

it.effect("hides a Codex copy only while its files are those of a listed plugin", () =>
  withHome(({ home, agentFiles, put }) =>
    Effect.gen(function* () {
      const installed = ".claude/plugins/cache/tools/writer/1.0.0";
      yield* put(`${installed}/skills/notes/SKILL.md`, SKILL);
      yield* put(
        ".claude/plugins/installed_plugins.json",
        JSON.stringify({
          plugins: { "writer@tools": [{ scope: "user", installPath: `${home}/${installed}` }] },
        }),
      );
      yield* put(
        "code/tools/.claude-plugin/marketplace.json",
        JSON.stringify({ name: "tools", plugins: [{ name: "writer", source: "./writer" }] }),
      );
      yield* put("code/tools/writer/skills/notes/SKILL.md", SKILL);
      yield* put(".agents/skills/writer/skills/notes/SKILL.md", SKILL);
      yield* put(".agents/skills/other/SKILL.md", SKILL);
      const shown = Effect.map(agentFiles.skills, ({ repositories, ownSkills }) => ({
        copies: repositories.map(({ codexCopies }) => codexCopies === true),
        own: ownSkills.map(({ name }) => name),
      }));
      assert.deepStrictEqual(yield* shown, { copies: [true], own: ["other"] });

      // An edit that was not sent yet doesn't make the copy the user's own.
      yield* agentFiles.linkRepository({ folder: "~/code/tools" });
      const path = `${home}/code/tools/writer/skills/notes/SKILL.md`;
      yield* agentFiles.write({ path, contents: "new", previousContents: SKILL });
      assert.deepStrictEqual(yield* shown, { copies: [true], own: ["other"] });

      yield* put(".agents/skills/writer/mine.md", "only here");
      assert.deepStrictEqual(yield* shown, { copies: [false], own: ["other", "writer"] });
    }),
  ),
);

it.effect("creates and imports skills without replacing one or copying links", () =>
  withHome(({ home, agentFiles, put, link }) =>
    Effect.gen(function* () {
      const location = `${home}/.claude/skills`;
      const created = yield* agentFiles.createSkill({
        location,
        name: "notes",
        description: 'a: "b"',
      });
      assert.include((yield* agentFiles.read(created)).contents, 'description: "a: \\"b\\""');
      assert.strictEqual(
        yield* failureOf(agentFiles.createSkill({ location, name: "notes" })),
        "already_exists",
      );
      assert.strictEqual(
        yield* failureOf(agentFiles.createSkill({ location: `${home}/.ssh`, name: "x" })),
        "outside",
      );

      yield* put(".ssh/id_rsa", "secret");
      yield* put("Downloads/report/SKILL.md", SKILL);
      yield* put("Downloads/report/.git/config", "[core]");
      yield* put("Downloads/report/assets/a.md", "a");
      yield* link(".ssh/id_rsa", "Downloads/report/key");
      const folder = "~/Downloads/report";
      const imported = yield* agentFiles.importSkill({ location, folder });
      assert.strictEqual(imported.skippedLinks, 1);
      const report = (yield* agentFiles.skills).ownSkills.find(({ name }) => name === "report");
      assert.deepStrictEqual(
        report?.entries.map((entry) => entry.path),
        ["SKILL.md", "assets", "assets/a.md"],
      );
      assert.deepStrictEqual(report?.agents, ["Claude", "Muse"]);
      assert.strictEqual(
        yield* failureOf(agentFiles.importSkill({ location, folder })),
        "already_exists",
      );
    }),
  ),
);

it.effect("deletes the user's own skills only, and never through a link", () =>
  withHome(({ home, agentFiles, put, link, text }) =>
    Effect.gen(function* () {
      const remove = (file: string) => failureOf(agentFiles.remove({ path: `${home}/${file}` }));
      const cached = ".codex/plugins/cache/shop/writer/1.0.0/skills/notes";
      yield* put(`${cached}/SKILL.md`, SKILL);
      yield* put("work/notes/SKILL.md", "work");
      yield* put(".claude/CLAUDE.md", "rules");
      yield* put(".claude/skills/notes/SKILL.md", SKILL);
      yield* put(".claude/skills/notes/a.md", "a");
      yield* link("work/notes", ".claude/skills/notes/shared");
      yield* link("work/notes", ".claude/skills/outside");
      yield* link(cached, ".claude/skills/plugin");
      yield* link(".claude/skills/notes", ".agents/skills/notes");

      const codex = (yield* agentFiles.skills).repositories[0];
      assert.deepInclude(codex, { name: "shop", agent: "Codex", editable: false });

      for (const file of [
        ".claude/skills",
        ".claude/CLAUDE.md",
        ".claude/skills/../CLAUDE.md",
        "work/notes",
        `${cached}/SKILL.md`,
        ".claude/skills/outside/SKILL.md",
        ".claude/skills/notes/shared/SKILL.md",
        ".claude/skills/plugin/SKILL.md",
        ".agents/skills/notes/SKILL.md",
      ]) {
        assert.strictEqual(yield* remove(file), "outside", file);
      }
      assert.strictEqual(yield* remove(".claude/skills/outside"), "allowed");
      assert.strictEqual(yield* remove(".claude/skills/plugin"), "allowed");
      assert.strictEqual(yield* remove(".claude/skills/notes/a.md"), "allowed");
      assert.strictEqual(yield* remove(".claude/skills/notes"), "allowed");
      assert.strictEqual(yield* text("work/notes/SKILL.md"), "work");
      assert.strictEqual(yield* text(`${cached}/SKILL.md`), SKILL);

      // The link that led to the deleted skill stays listed, so it can go too.
      const left = (yield* agentFiles.skills).ownSkills;
      assert.deepStrictEqual(
        left.map(({ location }) => location),
        ["~/.agents/skills/notes"],
      );
      assert.strictEqual(yield* remove(".agents/skills/notes"), "allowed");
    }),
  ),
);

it.effect("deletes nothing but skills where the skills folder is a link to other folders", () =>
  withHome(({ home, agentFiles, put, link, text }) =>
    Effect.gen(function* () {
      const remove = (name: string) =>
        failureOf(agentFiles.remove({ path: `${home}/.claude/skills/${name}` }));
      yield* put("Documents/taxes/2026/return.md", "taxes");
      yield* put("Documents/notes/SKILL.md", SKILL);
      yield* put("Documents/notes/a.md", "a");
      yield* put(".claude/CLAUDE.md", "rules");
      yield* link("Documents", ".claude/skills");

      for (const name of ["taxes", "taxes/2026", "taxes/2026/return.md"]) {
        assert.strictEqual(yield* remove(name), "outside", name);
      }
      assert.strictEqual(yield* text("Documents/taxes/2026/return.md"), "taxes");
      assert.strictEqual(yield* remove("notes/a.md"), "allowed");
      assert.strictEqual(yield* remove("notes"), "allowed");
    }),
  ),
);

it.effect("shows the text each agent gets from T3 Code", () =>
  withHome(({ agentFiles }) =>
    Effect.gen(function* () {
      const { agents } = yield* agentFiles.instructions;
      assert.deepStrictEqual(
        agents.map(({ agent }) => agent),
        ["Claude", "Codex", "Antigravity", "Muse"],
      );
      for (const { driver } of agents) {
        const { contents } = yield* agentFiles.addedInstructions({ driver });
        assert.include(contents, "<runtime_info>");
        assert.include(contents, "### Questions to the user");
        assert.notInclude(contents, "<user_request>");
      }
      assert.strictEqual(
        yield* failureOf(
          agentFiles.addedInstructions({ driver: ProviderDriverKind.make("unknown") }),
        ),
        "not_found",
      );
    }),
  ),
);
