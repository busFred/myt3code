import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import type { SkillSendCheck } from "@t3tools/contracts/agentFiles";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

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
const INNER_GIT = "repo/.git/modules/plugins/inner";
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
  const link = (to: string, file: string) =>
    fs
      .makeDirectory(path.dirname(at(file)), { recursive: true })
      .pipe(Effect.andThen(fs.symlink(at(to), at(file))), Effect.orDie);
  const exists = (file: string) => fs.exists(at(file)).pipe(Effect.orDie);
  const hook = (name: string, script: string, repository = "repo/.git") =>
    put(`${repository}/hooks/${name}`, `#!/bin/sh\n${script}\n`).pipe(
      Effect.andThen(fs.chmod(at(`${repository}/hooks/${name}`), 0o755)),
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
  return { home, folder: at("repo"), git, put, text, link, exists, hook, save, server };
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
          isSending: false,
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

const tick = (check: SkillSendCheck, ...paths: ReadonlyArray<string>) => ({
  state: check.state,
  files: check.files
    .filter(({ path }) => paths.includes(path))
    .map(({ path, id }) => ({ path, id })),
  message: "Say it better",
});
const onlyFor =
  (command: string, change: (run: Effect.Effect<Ran, RunError>) => Effect.Effect<Ran, RunError>) =>
  (run: Run): Run =>
  (input) =>
    input.args[0] === command ? change(run(input)) : run(input);
type Ran = Effect.Success<ReturnType<Run>>;
type RunError = Effect.Error<ReturnType<Run>>;

it.live("leaves a file alone that Git ignores and the remote has now", () =>
  withHome(({ folder, git, put, text, save, server }) =>
    server(({ send, files }) =>
      Effect.gen(function* () {
        yield* git(".", "clone", "--quiet", "remote.git", "other");
        yield* put("other/notes.local", "theirs\n");
        yield* git("other", "add", ".");
        yield* git("other", "commit", "--quiet", "--message=other");
        yield* git("other", "push", "--quiet");
        yield* put("repo/.git/info/exclude", "notes.local\n");
        yield* put("repo/notes.local", "only here\n");
        yield* save(files, ALPHA, "mine\n");
        const error = yield* Effect.flip(
          send.send({ folder, ...ticked(yield* send.check({ folder })) }),
        );
        assert.strictEqual(yield* text("repo/notes.local"), "only here\n");
        assert.strictEqual(error.failure, "blocked");
        assert.include(error.message, "notes.local");
      }),
    ),
  ),
);

it.live("sends commits someone made in an inner repository only when they were ticked", () =>
  withHome(({ folder, git, put, save, server }) =>
    server(({ send, files }) =>
      Effect.gen(function* () {
        yield* put("repo/plugins/inner/skills/agent.md", "by an agent\n");
        yield* git("repo/plugins/inner", "add", ".");
        yield* git("repo/plugins/inner", "commit", "--quiet", "--message=agent");
        yield* save(files, INNER, "three, better\n");
        const check = yield* send.check({ folder });
        assert.deepInclude(
          check.files.find(({ path }) => path === "plugins/inner"),
          {
            editedHere: false,
            newCommits: { count: 1, files: ["plugins/inner/skills/agent.md"], moreFiles: 0 },
          },
        );
        const before = yield* git("inner.git", "rev-parse", "main");
        assert.strictEqual(
          yield* failureOf(send.send({ folder, ...tick(check, INNER) })),
          "blocked",
        );
        assert.strictEqual(yield* git("inner.git", "rev-parse", "main"), before);
        yield* send.send({ folder, ...tick(check, INNER, "plugins/inner") });
        assert.strictEqual(yield* git("inner.git", "show", "main:skills/agent.md"), "by an agent");
      }),
    ),
  ),
);

it.live("sends no commit that was made while it was at work", () =>
  withHome(({ folder, git, put, save, server }) =>
    Effect.gen(function* () {
      let when = "";
      let seen = 0;
      const commitNow = Effect.gen(function* () {
        when = "";
        yield* put("repo/agent.md", `${seen}\n`);
        yield* git("repo", "add", "agent.md");
        yield* git("repo", "commit", "--quiet", "--message=agent", "--", "agent.md");
        seen += 1;
      }).pipe(Effect.orDie);
      yield* server(
        ({ send, files }) =>
          Effect.gen(function* () {
            const before = yield* git("remote.git", "rev-parse", "main");
            for (const [index, command] of ["fetch", "rev-parse 2", "commit"].entries()) {
              yield* save(files, ALPHA, `one ${index}\n`);
              const input = ticked(yield* send.check({ folder }));
              when = command;
              assert.strictEqual(
                yield* failureOf(send.send({ folder, ...input })),
                command === "commit" ? "commit_kept" : "changed",
                command,
              );
              assert.strictEqual(seen, index + 1, command);
              assert.strictEqual(yield* git("remote.git", "rev-parse", "main"), before);
            }
          }),
        (run) => (input) => {
          const isInspecting = input.args.includes("--show-cdup");
          if (when === "rev-parse 2" && isInspecting) {
            when = "rev-parse";
            return run(input);
          }
          const isNow = when === "rev-parse" ? isInspecting : input.args[0] === when;
          return isNow ? commitNow.pipe(Effect.andThen(run(input))) : run(input);
        },
      );
    }),
  ),
);

it.live("asks where it pushed to when the answer of a push is lost", () =>
  withHome(({ folder, git, save, server }) =>
    Effect.gen(function* () {
      // Reads from one address into names of its own, and pushes to another one.
      yield* git(".", "clone", "--quiet", "--mirror", "remote.git", "mirror.git");
      const mirror = `${folder}/../mirror.git`;
      yield* git("repo", "config", "remote.origin.pushurl", `${folder}/../remote.git`);
      yield* git("repo", "config", "remote.origin.url", mirror);
      yield* git("repo", "config", "remote.origin.fetch", "+refs/heads/*:refs/elsewhere/*");
      yield* git("repo", "fetch", "--quiet");
      const lost = onlyFor("push", (push) =>
        push.pipe(
          Effect.map((ran) => ({
            ...ran,
            code: ChildProcessSpawner.ExitCode(1),
            stderr: "fatal: the remote end hung up unexpectedly",
          })),
        ),
      );
      yield* server(
        ({ send, files }) =>
          Effect.gen(function* () {
            yield* save(files, ALPHA, "one, better\n");
            yield* send.send({ folder, ...ticked(yield* send.check({ folder })) });
          }),
        lost,
      );
      assert.strictEqual(yield* git("remote.git", "show", `main:${ALPHA}`), "one, better");
      assert.strictEqual(yield* git("repo", "status", "--porcelain"), "");

      yield* git("mirror.git", "fetch", "--quiet");
      yield* server(({ send, files }) =>
        Effect.gen(function* () {
          yield* save(files, ALPHA, "one, best\n");
          const input = ticked(yield* send.check({ folder }));
          yield* git("repo", "config", "remote.origin.pushurl", `${folder}/../gone.git`);
          const error = yield* Effect.flip(send.send({ folder, ...input }));
          assert.strictEqual(error.failure, "commit_kept");
          assert.include(error.message, "not certain");
        }),
      );
      assert.strictEqual(yield* git("repo", "show", `HEAD:${ALPHA}`), "one, best");
    }),
  ),
);

it.live("refuses a file whose staged text is not the one on the disk", () =>
  withHome(({ folder, git, put, save, server }) =>
    server(({ send, files }) =>
      Effect.gen(function* () {
        yield* put(`repo/${ALPHA}`, "staged by hand\n");
        yield* git("repo", "add", ALPHA);
        yield* save(files, ALPHA, "later\n");
        const check = yield* send.check({ folder });
        assert.isTrue(check.files.find(({ path }) => path === ALPHA)?.isPartlyStaged);
        assert.strictEqual(yield* failureOf(send.send({ folder, ...ticked(check) })), "blocked");
        assert.strictEqual(yield* git("repo", "show", `:${ALPHA}`), "staged by hand");
      }),
    ),
  ),
);

it.live("keeps a commit reachable, and shows what it holds before it goes along", () =>
  withHome(({ folder, git, text, hook, save, server }) =>
    server(({ send, files }) =>
      Effect.gen(function* () {
        yield* hook("pre-commit", "echo x > extra.md; git add extra.md", INNER_GIT);
        yield* save(files, INNER, "three, better\n");
        const error = yield* Effect.flip(
          send.send({ folder, ...ticked(yield* send.check({ folder })) }),
        );
        assert.strictEqual(error.failure, "commit_kept");
        const branch = /t3-code\/unsent-[\da-f]+/.exec(error.message)?.[0] ?? "";
        const kept = yield* git("repo/plugins/inner", "rev-parse", branch);
        assert.strictEqual(kept, yield* git("repo/plugins/inner", "rev-parse", "HEAD"));
        yield* hook("pre-commit", "exit 0", INNER_GIT);

        yield* hook("pre-commit", "echo x > also.md; git add also.md");
        yield* save(files, ALPHA, "one, better\n");
        const second = yield* send.check({ folder });
        assert.include(
          second.files.find(({ path }) => path === "plugins/inner")?.newCommits?.files ?? [],
          "plugins/inner/extra.md",
        );
        assert.strictEqual(
          yield* failureOf(send.send({ folder, ...tick(second, ALPHA, "plugins/inner") })),
          "commit_kept",
        );
        yield* hook("pre-commit", "exit 0");
        const third = yield* send.check({ folder });
        assert.strictEqual(third.commits, 1);
        assert.includeMembers([...third.commitFiles], ["also.md", ALPHA]);
        yield* send.send({ folder, ...ticked(third) });
        assert.strictEqual(yield* git("remote.git", "show", "main:also.md"), "x");
        assert.strictEqual(
          yield* git("repo/plugins/inner", "for-each-ref", "refs/heads/t3-code"),
          "",
        );
        assert.strictEqual(yield* text(`repo/${ALPHA}`), "one, better\n");
      }),
    ),
  ),
);

it.live("writes no version through a link", () =>
  withHome(({ folder, git, put, text, link, save, server }) =>
    server(({ send, files }) =>
      Effect.gen(function* () {
        const place = "plugins/alpha/.claude-plugin/plugin.json";
        yield* put("outside.json", PLUGIN);
        yield* git("repo", "rm", "--quiet", place);
        yield* link("outside.json", `repo/${place}`);
        yield* git("repo", "add", place);
        yield* git("repo", "commit", "--quiet", "--message=link");
        yield* git("repo", "push", "--quiet");
        yield* save(files, ALPHA, "one, better\n");
        const check = yield* send.check({ folder });
        assert.include(check.blocked, place);
        assert.strictEqual(yield* failureOf(send.send({ folder, ...ticked(check) })), "blocked");
        assert.strictEqual(yield* text("outside.json"), PLUGIN);
      }),
    ),
  ),
);

it.live("says how many files of earlier commits it does not list", () =>
  withHome(({ folder, git, put, server }) =>
    server(({ send }) =>
      Effect.gen(function* () {
        for (const place of ["repo", "repo/plugins/inner"]) {
          yield* Effect.forEach(
            Array.from({ length: 503 }, (_, index) => index),
            (index) => put(`${place}/many/${index}.md`, "x"),
            { concurrency: 20 },
          );
          yield* git(place, "add", "many");
          yield* git(place, "commit", "--quiet", "--message=many", "--", "many");
        }
        const check = yield* send.check({ folder });
        assert.lengthOf(check.commitFiles, 500);
        assert.strictEqual(check.moreCommitFiles, 3);
        const inner = check.files.find(({ path }) => path === "plugins/inner")?.newCommits;
        assert.lengthOf(inner?.files ?? [], 500);
        assert.strictEqual(inner?.moreFiles, 3);
      }),
    ),
  ),
);

it.live("starts no program of the repository to count, and answers while a send runs", () =>
  withHome(({ home, folder, git, put, exists, save, server }) =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const goOn = yield* Deferred.make<void>();
      yield* server(
        ({ send, files }) =>
          Effect.gen(function* () {
            yield* save(files, ALPHA, "one, better\n");
            yield* save(files, INNER, "three, better\n");
            for (const place of ["repo", "repo/plugins/inner"]) {
              yield* git(place, "config", "core.fsmonitor", `echo x >> ${home}/ran; echo`);
              yield* git(place, "config", "filter.odd.clean", `echo x >> ${home}/ran; cat`);
              yield* git(place, "config", "filter.odd.required", "true");
            }
            yield* put("repo/.git/info/attributes", "* filter=odd\n");
            yield* put(`${INNER_GIT}/info/attributes`, "* filter=odd\n");
            assert.deepInclude(yield* send.unsent({ folder }), { editedHere: 2, isSending: false });
            assert.isFalse(yield* exists("ran"));

            for (const place of ["repo", "repo/plugins/inner"]) {
              yield* git(place, "config", "--unset", "core.fsmonitor");
              yield* git(place, "config", "--remove-section", "filter.odd");
            }
            const input = ticked(yield* send.check({ folder }));
            const sending = yield* Effect.forkChild(send.send({ folder, ...input }));
            yield* Deferred.await(started);
            assert.isTrue((yield* send.unsent({ folder })).isSending);
            yield* Deferred.succeed(goOn, undefined);
            yield* Fiber.join(sending);
            assert.isFalse((yield* send.unsent({ folder })).isSending);
          }),
        onlyFor("push", (push) =>
          Deferred.succeed(started, undefined).pipe(
            Effect.andThen(Deferred.await(goOn)),
            Effect.andThen(push),
          ),
        ),
      );
    }),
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
  // After two fetches, a commit and a push in each repository, then what undoes a refused push.
  const [first, last] = isRefused ? [6, 9] : [3, 6];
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
