import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { type PluginUpdateInput, PluginName } from "@t3tools/contracts/agentFiles";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as PluginUpdate from "./PluginUpdate.ts";
import { shownOutput } from "./runCommand.ts";

const PLUGINS = ".claude/plugins";
const CHECKOUT = `${PLUGINS}/marketplaces/tools`;
const COPIES = ".agents/skills";

/** A home where a stand-in for Claude's command brings `next` files in, as an update would. */
const withHome = <A, E>(
  test: (home: {
    readonly update: (
      ...plugins: ReadonlyArray<string>
    ) => Effect.Effect<Readonly<Record<string, string>>>;
    readonly updateFrom: (marketplace: string) => Effect.Effect<Readonly<Record<string, string>>>;
    readonly calls: ReadonlyArray<string>;
    readonly put: (file: string, contents: string) => Effect.Effect<void>;
    readonly text: (file: string) => Effect.Effect<string>;
    readonly move: (from: string, to: string) => Effect.Effect<void>;
    readonly link: (to: string, file: string) => Effect.Effect<void>;
    readonly names: (folder: string) => Effect.Effect<ReadonlyArray<string>>;
  }) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const home = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "plugin-up-" }));
    const at = (file: string) => path.join(home, file);
    const put = (file: string, contents: string) =>
      fs
        .makeDirectory(path.dirname(at(file)), { recursive: true })
        .pipe(Effect.andThen(fs.writeFileString(at(file), contents)), Effect.orDie);
    const calls: Array<string> = [];
    const install = (version: string) =>
      Effect.gen(function* () {
        const names = ["alpha", "beta"];
        for (const name of names) {
          const cache = `${PLUGINS}/cache/tools/${name}/${version}`;
          for (const folder of [`${CHECKOUT}/plugins/${name}`, cache]) {
            yield* put(`${folder}/skills/one/SKILL.md`, `${name} ${version}\n`);
          }
          yield* put(`${cache}/.in_use/1`, "");
        }
        yield* put(
          `${PLUGINS}/installed_plugins.json`,
          JSON.stringify({
            plugins: Object.fromEntries(
              names.map((name) => [`${name}@tools`, [{ scope: "user", version }]]),
            ),
          }),
        );
      });
    yield* install("1.0.0");
    yield* put(
      `${CHECKOUT}/.claude-plugin/marketplace.json`,
      JSON.stringify({
        name: "tools",
        plugins: ["alpha", "beta"].map((name) => ({ name, source: `./plugins/${name}` })),
      }),
    );
    yield* put(
      `${PLUGINS}/known_marketplaces.json`,
      JSON.stringify({ tools: { installLocation: at(CHECKOUT) } }),
    );
    yield* fs.makeDirectory(at("t3"), { recursive: true });
    const runner = ProcessRunner.ProcessRunner.of({
      run: ({ command, args }) =>
        Effect.gen(function* () {
          calls.push([command, ...args].join(" "));
          if (args[1] === "marketplace") yield* install("2.0.0");
          return {
            stdout: "",
            stderr: "",
            code: ChildProcessSpawner.ExitCode(0),
            timedOut: false,
            stdoutTruncated: false,
            stderrTruncated: false,
            stdoutInvalidUtf8: false,
            stderrInvalidUtf8: false,
          };
        }),
    });
    return yield* Effect.gen(function* () {
      const service = yield* PluginUpdate.PluginUpdate;
      const run = (marketplace: string, [first = "alpha", ...others]: ReadonlyArray<string>) =>
        service
          .update({
            marketplace: PluginName.make(marketplace),
            plugins: [PluginName.make(first), ...others.map((name) => PluginName.make(name))],
          } satisfies PluginUpdateInput)
          .pipe(
            Effect.map(({ plugins }) =>
              Object.fromEntries(
                plugins.map(({ name, claude, codex }) => [name, `${claude} ${codex}`]),
              ),
            ),
            Effect.orDie,
          );
      return yield* test({
        update: (...plugins) => run("tools", plugins),
        updateFrom: (marketplace) => run(marketplace, []),
        calls,
        put,
        text: (file) => fs.readFileString(at(file)).pipe(Effect.orDie),
        move: (from, to) =>
          fs
            .makeDirectory(path.dirname(at(to)), { recursive: true })
            .pipe(Effect.andThen(fs.rename(at(from), at(to))), Effect.orDie),
        link: (to, file) =>
          fs
            .makeDirectory(path.dirname(at(file)), { recursive: true })
            .pipe(Effect.andThen(fs.symlink(at(to), at(file))), Effect.orDie),
        names: (folder) => fs.readDirectory(at(folder)).pipe(Effect.orElseSucceed(() => [])),
      });
    }).pipe(
      Effect.provide(
        PluginUpdate.layer.pipe(
          Layer.provide(Layer.succeed(ProcessRunner.ProcessRunner, runner)),
          Layer.provide(
            ServerSettings.layerTest({
              providerInstances: {
                [ProviderInstanceId.make("claudeAgent")]: {
                  driver: ProviderDriverKind.make("claudeAgent"),
                  enabled: true,
                },
              },
            }),
          ),
          Layer.provide(ServerConfig.layerTest(home, at("t3"))),
        ),
      ),
      Effect.provideService(HostProcess.HomeDirectory, home),
      Effect.provideService(HostProcess.Environment, {}),
      Effect.provideService(HostProcess.Platform, "linux"),
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

it.live("updates Claude's plugins and only Codex copies that nobody edited", () =>
  withHome(({ update, updateFrom, calls, put, text, names }) =>
    Effect.gen(function* () {
      const alpha = `${COPIES}/alpha/skills/one/SKILL.md`;
      const beta = `${COPIES}/beta/skills/one/SKILL.md`;
      yield* put(alpha, "alpha 1.0.0\r\n");
      yield* put(`${COPIES}/alpha/.git`, "gitdir: gone");
      yield* put(beta, "beta 1.0.0\n");
      yield* put(`${COPIES}/beta/notes.md`, "mine");
      assert.deepStrictEqual(yield* updateFrom("others"), { alpha: "missing failed" });
      assert.deepStrictEqual(calls, []);

      assert.deepStrictEqual(yield* update("alpha", "beta", "gamma"), {
        alpha: "updated updated",
        beta: "updated edited",
        gamma: "missing missing",
      });
      assert.deepStrictEqual(calls, [
        "claude plugin marketplace update tools",
        "claude plugin update alpha@tools --scope user",
        "claude plugin update beta@tools --scope user",
      ]);
      assert.strictEqual(yield* text(alpha), "alpha 2.0.0\n");
      assert.deepStrictEqual(yield* names(`${COPIES}/alpha`), ["skills"]);
      assert.strictEqual(yield* text(beta), "beta 1.0.0\n");
      assert.strictEqual(yield* text(`${COPIES}/beta/notes.md`), "mine");
      assert.deepStrictEqual(yield* update("alpha"), { alpha: "current current" });
    }),
  ),
);

it.live("puts a Codex copy back that was moved out when the server ended", () =>
  withHome(({ update, put, text, move, names }) =>
    Effect.gen(function* () {
      const holder = ".agents/.t3-code-skill-copies/alpha";
      yield* put(`${COPIES}/alpha/skills/one/SKILL.md`, "alpha, edited\n");
      yield* move(`${COPIES}/alpha`, `${holder}/5`);
      yield* put(`${holder}/new/skills/one/SKILL.md`, "half");
      yield* put(`${holder}/swapping`, "5");
      assert.deepStrictEqual(yield* update("alpha"), { alpha: "updated edited" });
      assert.strictEqual(yield* text(`${COPIES}/alpha/skills/one/SKILL.md`), "alpha, edited\n");

      // The one before stays until the next update has worked.
      yield* put(`${COPIES}/alpha/skills/one/SKILL.md`, "alpha 1.0.0\n");
      yield* update("alpha");
      const left = yield* names(holder);
      assert.notInclude(left, "swapping");
      const [kept] = left.filter((name) => name !== "new");
      assert.strictEqual(yield* text(`${holder}/${kept}/skills/one/SKILL.md`), "alpha 1.0.0\n");

      // One the user deleted since then is not such a case.
      yield* move(`${COPIES}/alpha`, "trash/alpha");
      assert.deepStrictEqual(yield* update("alpha"), { alpha: "current missing" });
      assert.deepStrictEqual(yield* names(COPIES), []);
    }),
  ),
);

it("takes no name that is more than a name", () => {
  const isPluginName = Schema.is(PluginName);
  for (const name of ["alpha", "my.skills", "a_b-2", "console"]) assert.isTrue(isPluginName(name));
  for (const name of [
    "",
    "-y",
    "--scope",
    "..",
    "a..b",
    "a/b",
    "a\\b",
    "a@b",
    "a b",
    "a;b",
    "$(a)",
    "a\n",
    "a.",
    "CON",
    "nul.txt",
    "x".repeat(65),
  ]) {
    assert.isFalse(isPluginName(name), name);
  }
});

it("shows what a program said without passwords", () => {
  for (const line of [
    "fatal: unable to access 'https://me:s3cret@example.com/x.git?key=s3cret': 403",
    "fatal: unable to access 'https://me:p@s3cret@example.com/x.git'",
    "remote: token ghp_s3cret expired",
    "error: Authorization: Bearer s3cret",
    "error: Authorization: Basic s3cret",
    'error: header "Authorization": "token s3cret"',
    "error: GITHUB_TOKEN=s3cret",
    "error: access_token=s3cret",
    "error: AWS_SECRET_ACCESS_KEY=s3cret",
    'error: {"token":"s3cret"}',
    'error: {"client_secret" : "s3cret two"}',
    "error: password: s3cret",
    "error: sent s3cret0123456789abcdefghijklmnopqrstuvwxyz",
  ]) {
    const shown = shownOutput(`hint: something\n\u001b[31m${line}\u001b[0m`);
    assert.notInclude(shown, "s3cret", line);
    assert.notInclude(shown, "\u001b");
    assert.notInclude(shown, "hint");
  }
  const commit = "4da47dd66dc5cf626904e763cc3e13822c950c1a";
  const plain = `error: ${commit} is not on https://example.com/x.git`;
  assert.strictEqual(shownOutput(plain), plain);
});
