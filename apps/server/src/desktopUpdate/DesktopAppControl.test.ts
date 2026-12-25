// oxlint-disable effecttsgo/node-builtin-import -- The fixture binds the same local socket the desktop app does.
import * as NodeFSP from "node:fs/promises";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { resolveDesktopAppControlAddress } from "@t3tools/shared/desktopAppControl";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";

import * as ServerConfig from "../config.ts";
import * as DesktopAppControl from "./DesktopAppControl.ts";

type Answer = (request: Record<string, unknown>, socket: NodeNet.Socket) => void;

/** An app that listens for this home, or none; the first line sent to it lands in `received`. */
const harness = Effect.fn("test.desktop_app_control")(function* (answer?: Answer) {
  const fs = yield* FileSystem.FileSystem;
  const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-app-control-test-" });
  const config = yield* ServerConfig.ServerConfig.pipe(
    Effect.provide(ServerConfig.layerTest(process.cwd(), baseDir)),
  );
  const received: string[] = [];
  if (answer) {
    const target = resolveDesktopAppControlAddress({
      stateDir: config.stateDir,
      platform: yield* HostProcess.Platform,
      tempDir: NodeOS.tmpdir(),
      userId: yield* HostProcess.UserId,
      joinPath: NodePath.join,
    });
    yield* Effect.acquireRelease(
      Effect.promise(async () => {
        if (target.directory !== null) {
          await NodeFSP.mkdir(target.directory, { recursive: true, mode: 0o700 });
        }
        const server = NodeNet.createServer((socket) => {
          socket.setEncoding("utf8");
          socket.once("data", (line: string) => {
            received.push(line);
            answer(JSON.parse(line), socket);
          });
        });
        await new Promise<void>((resolve) => server.listen(target.address, resolve));
        return server;
      }),
      (server) =>
        Effect.promise(() => new Promise<void>((resolve) => server.close(() => resolve()))),
    );
  }
  const control = yield* DesktopAppControl.DesktopAppControl.pipe(
    Effect.provide(DesktopAppControl.layer.pipe(Layer.provide(ServerConfig.layer(config)))),
  );
  const restarted = yield* Ref.make(false);
  const requestUpdate = control
    .requestUpdate(Ref.set(restarted, true))
    .pipe(Effect.catch((error) => Effect.succeed(error.reason)));
  return { control, requestUpdate, restarted, received };
});

const line = (socket: NodeNet.Socket, request: Record<string, unknown>, message: object) =>
  socket.write(`${JSON.stringify({ version: 1, requestId: request.requestId, ...message })}\n`);

const app =
  (onUpdate: Answer): Answer =>
  (request, socket) => {
    if (request.type === "update-app") return onUpdate(request, socket);
    line(socket, request, { type: "app-status", appVersion: "1.1.0" });
    socket.end();
  };

it.layer(Layer.merge(NodeServices.layer, NodeCrypto.layer))("desktop app control", (it) => {
  it.effect.each<{ name: string; answer?: Answer; presence: DesktopAppControl.DesktopAppPresence }>(
    [
      { name: "no app", presence: { _tag: "closed" } },
      {
        name: "an app that knows the question",
        answer: app(() => {}),
        presence: { _tag: "open", version: "1.1.0" },
      },
      {
        name: "an app from before it",
        answer: (request, socket) => {
          line(socket, request, { ok: false, code: "invalid-request", message: "invalid" });
          socket.end();
        },
        presence: { _tag: "silent" },
      },
      {
        name: "an app that hangs up",
        answer: (_request, socket) => socket.destroy(),
        presence: { _tag: "silent" },
      },
    ],
  )("finds $name", ({ answer, presence }) =>
    Effect.gen(function* () {
      const { control } = yield* harness(answer);
      expect(yield* control.presence).toEqual(presence);
    }),
  );

  it.effect("asks for the update without naming a version, an address or a path", () =>
    Effect.gen(function* () {
      const { requestUpdate, restarted, received } = yield* harness(
        app((request, socket) => {
          line(socket, request, { type: "update-started" });
          line(socket, request, { type: "update-restarting" });
          socket.end();
        }),
      );
      expect(yield* requestUpdate).toBeUndefined();
      expect(yield* Ref.get(restarted)).toBe(true);
      expect(Object.keys(JSON.parse(received.at(-1)!)).toSorted()).toEqual([
        "requestId",
        "type",
        "version",
      ]);
    }),
  );

  it.effect.each<{ name: string; answer: Answer; reason: string }>([
    {
      name: "refuses",
      answer: (request, socket) =>
        line(socket, request, { type: "update-refused", reason: "Unsaved settings there." }),
      reason: "Unsaved settings there.",
    },
    {
      name: "refuses after it said it restarts",
      answer: (request, socket) => {
        line(socket, request, { type: "update-restarting" });
        line(socket, request, { type: "update-refused", reason: "The install failed there." });
      },
      reason: "The install failed there.",
    },
    {
      name: "quits before it could update",
      answer: (request, socket) => {
        line(socket, request, { type: "update-started" });
        socket.end();
      },
      reason: "T3 Code there closed before it could update. Try again.",
    },
  ])("fails when the app $name", ({ answer, reason }) =>
    Effect.gen(function* () {
      const { requestUpdate } = yield* harness(app(answer));
      expect(yield* requestUpdate).toBe(reason);
    }),
  );
});
