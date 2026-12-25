import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import type { SkillSendCheck } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as KnownWorkspaces from "../workspace/KnownWorkspaces.ts";
import * as WorkspaceEntries from "../workspace/WorkspaceEntries.ts";
import * as WorkspaceFileSystem from "../workspace/WorkspaceFileSystem.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import * as AgentFiles from "./AgentFiles.ts";
import * as SkillSend from "./SkillSend.ts";

const layerWorkspaceFiles = WorkspaceFileSystem.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      WorkspacePaths.layer,
      WorkspaceEntries.layer.pipe(Layer.provide(WorkspacePaths.layer)),
      Layer.succeed(
        KnownWorkspaces.KnownWorkspaces,
        KnownWorkspaces.KnownWorkspaces.of({
          contains: () => Effect.succeed(false),
          assertContains: (cwd) => Effect.fail(new KnownWorkspaces.UnknownWorkspaceError({ cwd })),
        }),
      ),
    ),
  ),
);

type Run = ProcessRunner.ProcessRunner["Service"]["run"];
type Watch = (run: Run) => Run;

const ALPHA = "plugins/alpha/skills/one/SKILL.md";
const BETA = "plugins/beta/skills/two/SKILL.md";
const INNER = "plugins/inner/skills/three/SKILL.md";
const MARKETPLACE = `{
  "name": "tools",
  "plugins": [
    { "name": "alpha", "source": "./plugins/alpha" },
    { "name": "beta", "version": "2.9", "source": "./plugins/beta" },
    { "name": "inner", "source": "./plugins/inner", "strict": false }
  ]
}
`;
const PLUGIN = `{ "name": "alpha",\n\t"version" : "0.1.9", "tags": ["version"] }\n`;

/** A user's home with a linked plugin repository, one inside it, and their bare remotes. */
const makeHome = Effect.fn(function* (template?: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const runner = yield* ProcessRunner.make();
  const home = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "skill-send-" }));
  const at = (file: string) => path.join(home, file);
  if (template !== undefined) yield* fs.copy(template, home, { overwrite: true });
  const environment = {
    ...(yield* HostProcess.Environment),
    HOME: home,
    USERPROFILE: home,
    GIT_CONFIG_GLOBAL: at(".gitconfig"),
    GIT_CONFIG_NOSYSTEM: "1",
    T3CODE_TEST_TOKEN: "of-this-app",
    CLAUDE_CODE_MESSAGING_TOKEN: "of-an-agent",
  };
  const git = Effect.fn(function* (folder: string, ...args: ReadonlyArray<string>) {
    const output = yield* runner
      .run({ command: "git", args, cwd: at(folder), env: environment })
      .pipe(Effect.orDie);
    assert.strictEqual(Number(output.code), 0, `git ${args.join(" ")}: ${output.stderr}`);
    return output.stdout.trimEnd();
  });
  const put = (file: string, contents: string) =>
    fs
      .makeDirectory(path.dirname(at(file)), { recursive: true })
      .pipe(Effect.andThen(fs.writeFileString(at(file), contents)), Effect.orDie);
  const text = (file: string) => fs.readFileString(at(file)).pipe(Effect.orDie);
  const hook = (name: string, script: string) =>
    put(`repo/.git/hooks/${name}`, `#!/bin/sh\n${script}\n`).pipe(
      Effect.andThen(fs.chmod(at(`repo/.git/hooks/${name}`), 0o755)),
      Effect.orDie,
    );

  if (template === undefined) {
    yield* put(
      ".gitconfig",
      '[user]\n\tname = Test\n\temail = test@example.com\n[protocol "file"]\n\tallow = always\n[init]\n\tdefaultBranch = main\n',
    );
    for (const remote of ["remote.git", "inner.git"]) {
      yield* fs.makeDirectory(at(remote));
      yield* git(remote, "init", "--quiet", "--bare");
    }
    yield* put("inner-work/skills/three/SKILL.md", "three\n");
    yield* git("inner-work", "init", "--quiet");
    yield* git("inner-work", "add", ".");
    yield* git("inner-work", "commit", "--quiet", "--message=inner");
    yield* git("inner-work", "push", "--quiet", at("inner.git"), "main");
    yield* put("repo/.claude-plugin/marketplace.json", MARKETPLACE);
    yield* put("repo/plugins/alpha/.claude-plugin/plugin.json", PLUGIN);
    yield* put(`repo/${ALPHA}`, "one\n");
    yield* put(`repo/${BETA}`, "two\n");
    yield* put("repo/README.md", "read\n");
    yield* git("repo", "init", "--quiet");
    yield* git("repo", "remote", "add", "origin", "../remote.git");
    yield* git("repo", "submodule", "--quiet", "add", "../inner.git", "plugins/inner");
    yield* git("repo/plugins/inner", "checkout", "--quiet", "--detach");
    yield* git("repo", "add", ".");
    yield* git("repo", "commit", "--quiet", "--message=first");
    yield* git("repo", "push", "--quiet", "--set-upstream", "origin", "main");
  }

  yield* git("repo", "remote", "set-url", "origin", at("remote.git"));
  yield* git("repo/plugins/inner", "remote", "set-url", "origin", at("inner.git"));

  /** A server on this home. A new one knows only what an earlier one left on the disk. */
  const server = <A, E, R>(
    use: (services: {
      readonly send: SkillSend.SkillSend["Service"];
      readonly files: AgentFiles.AgentFiles["Service"];
    }) => Effect.Effect<A, E, R>,
    watch: Watch = (run) => run,
  ) =>
    Effect.gen(function* () {
      return yield* use({
        send: yield* SkillSend.SkillSend,
        files: yield* AgentFiles.AgentFiles,
      });
    }).pipe(
      Effect.provide(
        SkillSend.layer.pipe(
          Layer.provideMerge(AgentFiles.layer),
          Layer.provide(layerWorkspaceFiles),
          Layer.provide(ServerSettings.layerTest({})),
          Layer.provide(
            Layer.succeed(
              ProcessRunner.ProcessRunner,
              ProcessRunner.ProcessRunner.of({ run: watch(runner.run) }),
            ),
          ),
          Layer.provide(ServerConfig.layerTest(home, at("t3"))),
        ),
      ),
      Effect.provideService(HostProcess.HomeDirectory, home),
      Effect.provideService(HostProcess.Environment, environment),
    );
  const save = Effect.fn(function* (
    files: AgentFiles.AgentFiles["Service"],
    file: string,
    contents: string,
  ) {
    const previousContents = yield* text(`repo/${file}`);
    yield* files.write({ path: at(`repo/${file}`), contents, previousContents });
  });
  yield* server(({ files }) => files.linkRepository({ folder: at("repo") }));
  return { home, folder: at("repo"), git, put, text, hook, save, server };
});

const withHome = <A, E>(
  test: (
    home: Effect.Success<ReturnType<typeof makeHome>>,
  ) => Effect.Effect<A, E, NodeServices.NodeServices>,
  template?: string,
) =>
  makeHome(template).pipe(Effect.flatMap(test), Effect.scoped, Effect.provide(NodeServices.layer));

const ticked = (check: SkillSendCheck) => ({
  state: check.state,
  files: check.files.filter((file) => file.editedHere).map(({ path, id }) => ({ path, id })),
  message: "Say it better",
});
const failureOf = <A>(effect: Effect.Effect<A, { readonly failure: string }>) =>
  effect.pipe(
    Effect.as("sent"),
    Effect.catch((error) => Effect.succeed(error.failure)),
  );
const versionIn = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ version: Schema.String })),
);

it.live("sends what was ticked and nothing else, an inner repository first", () =>
  withHome(({ folder, git, put, text, hook, save, server }) =>
    server(({ send, files }) =>
      Effect.gen(function* () {
        yield* hook("pre-commit", "env > ../hook-env");
        yield* save(files, ALPHA, "one, better\n");
        yield* save(files, INNER, "three, better\n");
        yield* put(`repo/${BETA}`, "two, by an agent\n");
        yield* put("repo/README.md", "staged by hand\n");
        yield* git("repo", "add", "README.md");

        assert.deepStrictEqual(yield* send.unsent({ folder }), {
          canSend: true,
          editedHere: 2,
          editedElsewhere: 2,
          commits: 0,
        });
        const check = yield* send.check({ folder });
        assert.deepStrictEqual(
          check.files.map(({ path, plugin, editedHere }) => [path, plugin, editedHere]),
          [
            [ALPHA, "alpha", true],
            [BETA, "beta", false],
            [INNER, "inner", true],
            ["README.md", undefined, false],
          ],
        );
        const sent = yield* send.send({ folder, ...ticked(check) });
        assert.deepStrictEqual(sent.plugins, [
          { name: "alpha", version: "0.1.10" },
          { name: "inner", version: null },
        ]);

        assert.strictEqual(
          yield* git("remote.git", "log", "-1", "--format=%an %s", "main"),
          "Test alpha 0.1.10, inner: Say it better",
        );
        assert.strictEqual(
          yield* git("remote.git", "show", "main:plugins/alpha/.claude-plugin/plugin.json"),
          PLUGIN.replace("0.1.9", "0.1.10").trimEnd(),
        );
        assert.strictEqual(yield* git("remote.git", "show", `main:${ALPHA}`), "one, better");
        assert.strictEqual(yield* git("remote.git", "show", `main:${BETA}`), "two");
        const inner = yield* git("remote.git", "rev-parse", "main:plugins/inner");
        assert.strictEqual(inner, yield* git("inner.git", "rev-parse", "main"));
        assert.strictEqual(
          yield* git("inner.git", "show", "main:skills/three/SKILL.md"),
          "three, better",
        );

        assert.strictEqual(yield* text(`repo/${BETA}`), "two, by an agent\n");
        assert.strictEqual(yield* git("repo", "diff", "--cached", "--name-only"), "README.md");
        assert.strictEqual((yield* send.unsent({ folder })).editedHere, 0);
        const hookEnvironment = yield* text("hook-env");
        assert.notInclude(hookEnvironment, "of-this-app");
        assert.notInclude(hookEnvironment, "of-an-agent");
      }),
    ),
  ),
);

it.live("leaves the repository as it was when the push is refused, unless something changed", () =>
  withHome(({ folder, git, put, text, hook, save, server }) =>
    server(({ send, files }) =>
      Effect.gen(function* () {
        const sendTicked = Effect.gen(function* () {
          return yield* failureOf(send.send({ folder, ...ticked(yield* send.check({ folder })) }));
        });
        yield* save(files, ALPHA, "mine\n");
        yield* hook("pre-push", "echo no >&2; exit 1");
        const before = yield* git("repo", "status", "--porcelain");
        const head = yield* git("repo", "rev-parse", "HEAD");
        assert.strictEqual(yield* sendTicked, "not_sent");
        assert.strictEqual(yield* git("repo", "status", "--porcelain"), before);
        assert.strictEqual(yield* git("repo", "rev-parse", "HEAD"), head);
        assert.strictEqual(yield* text("repo/plugins/alpha/.claude-plugin/plugin.json"), PLUGIN);
        assert.strictEqual((yield* send.unsent({ folder })).editedHere, 1);

        // The user saves again while the push runs.
        yield* hook("pre-push", `echo newer > ${ALPHA}; exit 1`);
        assert.strictEqual(yield* sendTicked, "commit_kept");
        assert.strictEqual(yield* text(`repo/${ALPHA}`), "newer\n");
        assert.strictEqual(yield* git("repo", "show", `HEAD:${ALPHA}`), "mine");

        yield* hook("pre-push", "exit 0");
        assert.deepInclude(yield* send.unsent({ folder }), { editedElsewhere: 1, commits: 1 });
        assert.strictEqual(yield* sendTicked, "sent");
        assert.strictEqual(yield* git("remote.git", "show", `main:${ALPHA}`), "mine");
        assert.strictEqual(
          versionIn(
            yield* git("remote.git", "show", "main:plugins/alpha/.claude-plugin/plugin.json"),
          ).version,
          "0.1.10",
        );
        yield* put("repo/plugins/alpha/left.md", "still here\n");
        assert.strictEqual(yield* text(`repo/${ALPHA}`), "newer\n");
      }),
    ),
  ),
);

it.live("stops when the list is out of date, and never writes over a file to catch up", () =>
  withHome(({ folder, git, put, text, save, server }) =>
    server(({ send, files }) =>
      Effect.gen(function* () {
        yield* save(files, ALPHA, "mine\n");
        const early = ticked(yield* send.check({ folder }));
        yield* save(files, ALPHA, "mine, later\n");
        assert.strictEqual(yield* failureOf(send.send({ folder, ...early })), "changed");

        const elsewhere = Effect.fn(function* (file: string, contents: string) {
          yield* git("other", "pull", "--quiet");
          yield* put(`other/${file}`, contents);
          yield* git("other", "commit", "--quiet", "--all", "--message=other");
          yield* git("other", "push", "--quiet");
        });
        yield* git(".", "clone", "--quiet", "remote.git", "other");
        const shown = ticked(yield* send.check({ folder }));
        yield* elsewhere(BETA, "theirs\n");
        assert.strictEqual(yield* failureOf(send.send({ folder, ...shown })), "changed");
        const fresh = ticked(yield* send.check({ folder }));
        assert.strictEqual(yield* failureOf(send.send({ folder, ...fresh })), "sent");
        assert.strictEqual(yield* text(`repo/${BETA}`), "theirs\n");
        assert.strictEqual(yield* git("remote.git", "show", `main:${ALPHA}`), "mine, later");

        yield* elsewhere(ALPHA, "theirs\n");
        yield* save(files, ALPHA, "mine again\n");
        const clash = ticked(yield* send.check({ folder }));
        assert.strictEqual(yield* failureOf(send.send({ folder, ...clash })), "blocked");
        assert.strictEqual(yield* text(`repo/${ALPHA}`), "mine again\n");

        yield* git("repo", "switch", "--quiet", "--create", "aside");
        assert.strictEqual(yield* failureOf(send.check({ folder })), "blocked");
        assert.strictEqual(
          yield* failureOf(send.check({ folder: `${folder}/plugins` })),
          "blocked",
        );
      }),
    ),
  ),
);

const CHANGES = new Set(["fetch", "merge", "add", "commit", "push", "reset", "update-ref"]);

const endAnywhere = (isRefused: boolean) => {
  /** Ends the server at a change, before or after it; returns whether there was one that late. */
  const endAt = (template: string, step: number, isAfter: boolean) =>
    withHome(
      ({ folder, git, text, hook, save, server }) =>
        Effect.gen(function* () {
          if (isRefused) yield* hook("pre-push", "exit 1");
          const ended = yield* Deferred.make<boolean>();
          let changes = -Infinity;
          yield* server(
            ({ send, files }) =>
              Effect.gen(function* () {
                yield* save(files, ALPHA, "one, better\n");
                yield* save(files, INNER, "three, better\n");
                const input = ticked(yield* send.check({ folder }));
                changes = 0;
                yield* send
                  .send({ folder, ...input })
                  .pipe(
                    Effect.exit,
                    Effect.andThen(Deferred.succeed(ended, false)),
                    Effect.forkDetach,
                  );
                yield* Deferred.await(ended);
              }),
            (run) => (input) => {
              if (!CHANGES.has(input.args[0] ?? "")) return run(input);
              changes += 1;
              if (changes !== step) return run(input);
              return (isAfter ? Effect.exit(run(input)) : Effect.void).pipe(
                Effect.andThen(Deferred.succeed(ended, true)),
                Effect.andThen(Effect.never),
              );
            },
          );
          assert.strictEqual(yield* text(`repo/${ALPHA}`), "one, better\n");
          assert.strictEqual(yield* text(`repo/${INNER}`), "three, better\n");
          if (isRefused) yield* hook("pre-push", "exit 0");
          yield* server(({ send }) =>
            Effect.gen(function* () {
              const check = yield* send.check({ folder });
              const again = ticked(check);
              if (again.files.length === 0 && check.commits === 0) return;
              yield* send.send({ folder, ...again });
            }),
          );
          const plugin = "main:plugins/alpha/.claude-plugin/plugin.json";
          assert.strictEqual(yield* git("remote.git", "show", `main:${ALPHA}`), "one, better");
          assert.strictEqual(versionIn(yield* git("remote.git", "show", plugin)).version, "0.1.10");
          const inner = yield* git("remote.git", "rev-parse", "main:plugins/inner");
          assert.strictEqual(
            yield* git("inner.git", "show", `${inner}:skills/three/SKILL.md`),
            "three, better",
          );
          assert.strictEqual(yield* git("repo", "status", "--porcelain"), "");
          return yield* Deferred.await(ended);
        }),
      template,
    );
  // Two fetches, a commit and a push in each repository, then what undoes a refused push.
  const [first, last] = isRefused ? [6, 9] : [1, 6];
  const ends = Array.from({ length: last - first + 1 }, (_, index) => first + index).flatMap(
    (step) => [
      { step, isAfter: false },
      { step, isAfter: true },
    ],
  );
  return withHome(({ home }) =>
    Effect.gen(function* () {
      const reached = yield* Effect.forEach(
        [...ends, { step: last + 1, isAfter: false }],
        ({ step, isAfter }) => endAt(home, step, isAfter),
        { concurrency: 6 },
      );
      assert.deepStrictEqual(reached, [...ends.map(() => true), false]);
    }),
  );
};

it.live("keeps every saved text and goes on when the server ends between any two steps", () =>
  endAnywhere(false),
);

it.live("does so too while it takes a refused send back", () => endAnywhere(true));
