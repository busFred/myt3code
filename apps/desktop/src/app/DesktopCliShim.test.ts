// oxlint-disable effecttsgo/node-builtin-import -- Runs the rendered launcher in a real shell.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it as effectIt } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { afterEach, describe, expect, it } from "vite-plus/test";

import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import { type CliShimTarget, installedRuntime, renderCliShim } from "./DesktopCliShim.ts";

const directories: Array<string> = [];
afterEach(() => {
  for (const directory of directories.splice(0)) {
    NodeFS.rmSync(directory, { recursive: true, force: true });
  }
});

const tempRoot = () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-cli-shim-"));
  directories.push(root);
  return root;
};

const writeExecutable = (path: string, content: string) => {
  NodeFS.mkdirSync(NodePath.dirname(path), { recursive: true });
  NodeFS.writeFileSync(path, content, { mode: 0o755 });
};

const writeShim = (root: string, target: CliShimTarget, runtime?: string) => {
  const shim = NodePath.join(root, "bin", "t3");
  writeExecutable(shim, renderCliShim({ target, shimPath: shim, t3Home: `${root}/home`, runtime }));
  return shim;
};

const run = (shim: string, args: ReadonlyArray<string>, env: NodeJS.ProcessEnv = {}) =>
  NodeChildProcess.spawnSync(shim, args, {
    encoding: "utf8",
    env: { PATH: process.env.PATH, ...env },
  });

const REPORTER =
  '#!/bin/sh\necho "node=$ELECTRON_RUN_AS_NODE cli=$T3CODE_CLI_PATH home=$T3CODE_HOME appimage=$APPIMAGE"\nprintf "%s\\n" "$@"\nexit 3\n';

const fakeAppImage = (canMount = true, app = REPORTER) => {
  const root = tempRoot();
  const image = NodePath.join(root, "image");
  writeExecutable(NodePath.join(image, "t3code"), app);
  const appImage = NodePath.join(root, "T3 Code.AppImage");
  writeExecutable(
    appImage,
    [
      "#!/bin/sh",
      `if [ "$1" = --appimage-extract ]; then cp -R '${image}' squashfs-root; exit 0; fi`,
      '[ "$1" = --appimage-mount ] || exit 9',
      '[ -n "$APPIMAGE_EXTRACT_AND_RUN" ] && exit 8',
      // Like the FUSE runtime, any of these unmounts. fd 3 reports to the test when it is open.
      // Trapped before the mount is announced, or the test's probe can arrive first and be lost.
      "trap 'echo unmounted >&3 2>/dev/null; exit 0' TERM HUP INT",
      "trap 'echo mounted >&3 2>/dev/null' WINCH",
      `echo $$ >'${root}/mounter.pid'`,
      canMount ? `echo '${image}'` : 'echo "Cannot mount AppImage"; exit 1',
      "while :; do sleep 0.05; done",
      "",
    ].join("\n"),
  );
  const shim = writeShim(root, { kind: "appimage", appImage, executableName: "t3code" });
  return { root, image, appImage, shim };
};

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const hasSetsid = NodeChildProcess.spawnSync("setsid", ["true"]).status === 0;

describe("renderCliShim", () => {
  // The server skips its compile cache only under APPIMAGE; each mount path is new.
  it("tells the CLI it runs from the mounted AppImage", () => {
    const { appImage, shim } = fakeAppImage();
    const result = run(shim, ["--version"]);
    expect(result.status).toBe(3);
    expect(result.stdout).toContain(`appimage=${appImage}`);
    const closedStdin = NodeChildProcess.spawnSync("sh", ["-c", '"$0" --version <&-', shim]);
    expect(closedStdin.status).toBe(3);
  });

  // AppImageLauncher's binfmt-bypass runs the runtime as a child, and a caller that ignores HUP
  // leaves both ignoring it on top of the TERM the shim ignores.
  it.skipIf(!hasSetsid)("tears down the whole mounter session on exit", () => {
    const root = tempRoot();
    const image = NodePath.join(root, "image");
    // The CLI empties the mount, as the server's files leave it once the image is unmounted.
    writeExecutable(NodePath.join(image, "t3code"), '#!/bin/sh\nrm -f "$0"\nexit 3\n');
    const runtime = NodePath.join(root, "runtime");
    writeExecutable(
      runtime,
      [
        "#!/bin/sh",
        "trap '' HUP TERM",
        `echo $$ >'${root}/runtime.pid'`,
        `echo '${image}'`,
        "while :; do sleep 60; done",
        "",
      ].join("\n"),
    );
    const appImage = NodePath.join(root, "T3 Code.AppImage");
    writeExecutable(
      appImage,
      [
        "#!/bin/sh",
        '[ "$1" = --appimage-mount ] || exit 9',
        "trap '' HUP",
        `echo $$ >'${root}/wrapper.pid'`,
        `'${runtime}' &`,
        "wait",
        "",
      ].join("\n"),
    );
    const shim = writeShim(root, { kind: "appimage", appImage, executableName: "t3code" });
    const pids: Array<number> = [];
    try {
      expect(run(shim, ["--version"]).status).toBe(3);
      for (const name of ["wrapper.pid", "runtime.pid"]) {
        pids.push(Number(NodeFS.readFileSync(NodePath.join(root, name), "utf8")));
      }
      expect(pids.filter(isAlive)).toEqual([]);
      expect(NodeFS.existsSync(image)).toBe(false);
    } finally {
      for (const pid of pids) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {}
      }
    }
  });

  it("keeps the install's T3 home under sudo, unless one is set", () => {
    const root = tempRoot();
    writeExecutable(NodePath.join(root, "app"), REPORTER);
    const shim = writeShim(root, {
      kind: "direct",
      executable: NodePath.join(root, "app"),
      entry: "/bin.mjs",
    });
    expect(run(shim, []).stdout).toContain(`home=${root}/home`);
    expect(run(shim, [], { T3CODE_HOME: "/elsewhere" }).stdout).toContain("home=/elsewhere");
    const relative = NodeChildProcess.spawnSync("./bin/t3", [], { cwd: root, encoding: "utf8" });
    expect(relative.stdout).toContain(`cli=${shim}`);
  });

  it("runs an installed app's server directly", () => {
    const root = tempRoot();
    const executable = NodePath.join(root, "opt", "T3 Code", "t3code");
    writeExecutable(executable, REPORTER);
    const shim = writeShim(root, {
      kind: "direct",
      executable,
      entry: "/opt/T3's/app.asar/bin.mjs",
    });
    expect(run(shim, ["browser", "setup"]).stdout.split("\n").slice(1)).toEqual([
      "/opt/T3's/app.asar/bin.mjs",
      "browser",
      "setup",
      "",
    ]);
  });

  it("runs the installed t3, the app's own for another home, and once the runtime is gone", () => {
    const root = tempRoot();
    writeExecutable(NodePath.join(root, "app"), REPORTER);
    const runtime = NodePath.join(root, "home", "runtime", "versions", "1.2.3", "t3");
    writeExecutable(runtime, '#!/bin/sh\necho "runtime node=$ELECTRON_RUN_AS_NODE $*"\n');
    const shim = writeShim(
      root,
      { kind: "direct", executable: NodePath.join(root, "app"), entry: "/bin.mjs" },
      runtime,
    );
    expect(run(shim, ["update", "--yes"]).stdout).toBe("runtime node= update --yes\n");
    const otherHome = run(shim, ["update"], { T3CODE_HOME: NodePath.join(root, "other") });
    expect(otherHome.status).toBe(3);
    expect(otherHome.stdout).toContain(`home=${NodePath.join(root, "other")}`);
    NodeFS.rmSync(runtime);
    const fallback = run(shim, ["update"]);
    expect(fallback.status).toBe(3);
    expect(fallback.stdout).toContain("node=1");
  });

  it("writes a Windows launcher that keeps cmd from reinterpreting paths", () => {
    const executable = "C:\\Apps\\R&whoami&X 100%\\!CHANNEL!\\T3 Code.exe";
    const script = renderCliShim({
      target: { kind: "windows", executable, entry: "C:\\Apps\\server.asar\\bin.mjs" },
      shimPath: "C:\\Users\\José\\.t3\\bin\\t3.cmd",
      t3Home: "C:\\Users\\José\\.t3",
    });
    const lines = script.split("\r\n");
    expect(lines).toContain("setlocal EnableExtensions DisableDelayedExpansion");
    expect(lines).toContain("chcp 65001 >nul");
    expect(lines).toContain(
      'if exist "C:\\Apps\\R&whoami&X 100%%\\!CHANNEL!\\T3 Code.exe" goto run',
    );
    const bare = lines.filter(
      (line) => line.includes("whoami") && !/"[^"]*whoami[^"]*"/.test(line),
    );
    expect(bare).toEqual([]);
    expect(lines).toContain('set "T3CODE_CLI_PATH=C:\\Users\\José\\.t3\\bin\\t3.cmd"');
  });
});

effectIt.layer(NodeServices.layer)("installedRuntime", (it) => {
  it.effect.each([
    { name: "a recorded launcher wins", recorded: "1.2.3", service: "1.10.0", runs: "1.2.3" },
    {
      name: "only the service uses its runtime",
      recorded: undefined,
      service: "1.10.0",
      runs: "1.10.0",
    },
    {
      name: "a service on a removed runtime",
      recorded: undefined,
      service: "9.0.0",
      runs: undefined,
    },
    {
      name: "neither runs the bundled CLI",
      recorded: undefined,
      service: undefined,
      runs: undefined,
    },
  ])("$name", ({ recorded, service, runs }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-cli-shim-runtime-" });
      const runtime = (version: string) => path.join(baseDir, "runtime", "versions", version, "t3");
      for (const version of ["1.2.3", "1.10.0"]) {
        yield* fs.makeDirectory(path.dirname(runtime(version)), { recursive: true });
        yield* fs.writeFileString(runtime(version), "");
      }
      if (recorded !== undefined) {
        const launcher = path.join(baseDir, "a", "t3");
        yield* fs.makeDirectory(path.dirname(launcher), { recursive: true });
        yield* fs.writeFileString(launcher, `#!/bin/sh\nexec '${runtime(recorded)}' "$@"\n`);
        yield* fs.writeFileString(path.join(baseDir, "runtime", "launchers"), `${launcher}\n`);
      }
      if (service !== undefined) {
        yield* fs.writeFileString(
          path.join(baseDir, "runtime", "service-state.json"),
          JSON.stringify({ protocol: 4, activeVersion: service }),
        );
      }
      const found = yield* installedRuntime.pipe(
        Effect.provideService(DesktopEnvironment.DesktopEnvironment, {
          path,
          baseDir,
          platform: "linux",
        } as DesktopEnvironment.DesktopEnvironment["Service"]),
      );
      assert.equal(found, runs === undefined ? undefined : runtime(runs));
    }),
  );

  it.effect("is the runtime the most recently written recorded launcher runs", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-cli-shim-runtime-" });
      const runtime = (version: string) => path.join(baseDir, "runtime", "versions", version, "t3");
      for (const version of ["1.2.3", "1.10.0"]) {
        yield* fs.makeDirectory(path.dirname(runtime(version)), { recursive: true });
        yield* fs.writeFileString(runtime(version), "");
      }
      const script = (target: string) => `#!/bin/sh\nexec '${target}' "$@"\n`;
      const launchers = {
        older: path.join(baseDir, "a", "t3"),
        newer: path.join(baseDir, "b", "t3"),
        missing: path.join(baseDir, "c", "t3"),
        foreign: path.join(baseDir, "d", "t3"),
      };
      for (const launcher of Object.values(launchers)) {
        yield* fs.makeDirectory(path.dirname(launcher), { recursive: true });
      }
      // After a downgrade to 1.2.3, a launcher that failed to move still runs 1.10.0.
      yield* fs.writeFileString(launchers.newer, script(runtime("1.10.0")));
      yield* fs.utimes(launchers.newer, 0, 0);
      yield* fs.writeFileString(launchers.older, script(runtime("1.2.3")));
      yield* fs.writeFileString(launchers.missing, script(runtime("9.0.0")));
      yield* fs.writeFileString(launchers.foreign, script("/usr/local/bin/t3"));
      const find = installedRuntime.pipe(
        Effect.provideService(DesktopEnvironment.DesktopEnvironment, {
          path,
          baseDir,
          platform: "linux",
        } as DesktopEnvironment.DesktopEnvironment["Service"]),
      );
      assert.isUndefined(yield* find);
      yield* fs.writeFileString(
        path.join(baseDir, "runtime", "launchers"),
        `${Object.values(launchers).join("\n")}\n`,
      );
      assert.equal(yield* find, runtime("1.2.3"));
    }),
  );
});
