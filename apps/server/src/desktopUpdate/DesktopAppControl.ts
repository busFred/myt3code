// oxlint-disable effecttsgo/node-builtin-import -- The app's control socket needs lstat, which Effect's stat follows links instead of, and a raw local socket.
import * as NodeFSP from "node:fs/promises";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";

import {
  DesktopAppControlMessage,
  type DesktopAppControlRequest,
  DesktopAppUpdateFailedError,
} from "@t3tools/contracts/desktopAppUpdate";
import {
  type DesktopAppControlAddress,
  resolveDesktopAppControlAddress,
} from "@t3tools/shared/desktopAppControl";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";

const STATUS_TIMEOUT = Duration.seconds(5);
// As long as the app's own server gives it for a download.
const DOWNLOAD_TIMEOUT = Duration.minutes(20);
const QUIT_TIMEOUT = Duration.minutes(3);
const MAX_LINE_BYTES = 64 * 1024;
const decodeMessage = Schema.decodeUnknownOption(Schema.fromJsonString(DesktopAppControlMessage));

export type DesktopAppPresence =
  | { readonly _tag: "closed" }
  | {
      readonly _tag: "open";
      readonly version: string;
      /** Why it would refuse an update until someone there acts. */
      readonly refuses?: string;
    }
  /** Something listens there that does not know these requests: an older app, or one that hangs. */
  | { readonly _tag: "silent" };

/** The desktop app of this T3 home and OS user, over the socket `t3 app` also uses. */
export class DesktopAppControl extends Context.Service<
  DesktopAppControl,
  {
    readonly presence: Effect.Effect<DesktopAppPresence>;
    /** Succeeds once the app has quit to install; what came of it only the next app can tell. */
    readonly requestUpdate: (
      onRestarting: Effect.Effect<void>,
    ) => Effect.Effect<void, DesktopAppUpdateFailedError>;
  }
>()("t3/desktopUpdate/DesktopAppControl") {}

class NotConnected extends Schema.TaggedError<NotConnected>()("NotConnected", {}) {}

const ownedByThisUser = (address: DesktopAppControlAddress, userId: number | undefined) =>
  Effect.promise(() =>
    address.directory === null
      ? Promise.resolve(true)
      : NodeFSP.lstat(address.directory).then(
          (stat) => stat.isDirectory() && stat.uid === userId && (stat.mode & 0o077) === 0,
          () => false,
        ),
  );

/** One request, and the answers to it until the app closes the connection. */
const exchange = (address: string, request: DesktopAppControlRequest) =>
  Stream.callback<string, NotConnected>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const socket = NodeNet.createConnection(address);
        socket.setEncoding("utf8");
        let connected = false;
        let buffer = "";
        socket.once("connect", () => {
          connected = true;
          socket.write(`${JSON.stringify(request)}\n`);
        });
        socket.on("data", (chunk: string) => {
          buffer += chunk;
          if (buffer.length > MAX_LINE_BYTES) {
            socket.destroy();
            return;
          }
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";
          for (const line of lines) Queue.offerUnsafe(queue, line);
        });
        socket.once("error", () => {
          if (!connected) Queue.failCauseUnsafe(queue, Cause.fail(new NotConnected()));
        });
        socket.once("close", () => Queue.endUnsafe(queue));
        return socket;
      }),
      (socket) => Effect.sync(() => socket.destroy()),
    ),
  );

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const userId = yield* HostProcess.UserId;
  const random = yield* SecureRandom.SecureRandom;

  // A service has no TMPDIR where the session that opened the app may have one, or the reverse.
  const addresses = [...new Set([NodeOS.tmpdir(), ...(platform === "linux" ? ["/tmp"] : [])])].map(
    (tempDir) =>
      resolveDesktopAppControlAddress({
        stateDir: path.resolve(config.stateDir),
        platform,
        tempDir,
        userId,
        joinPath: path.join,
      }),
  );

  const send = Effect.fnUntraced(function* (
    address: string,
    type: DesktopAppControlRequest["type"],
  ) {
    const requestId = yield* random.uuidV4().pipe(Effect.orDie);
    return exchange(address, { version: 1, requestId, type }).pipe(
      Stream.map((line) => decodeMessage(line)),
      Stream.filter(
        (message): message is Option.Some<DesktopAppControlMessage> =>
          Option.isSome(message) && message.value.requestId === requestId,
      ),
      Stream.map((message) => message.value),
    );
  }, Stream.unwrap);

  const presenceAt = (address: string) =>
    send(address, "app-status").pipe(
      Stream.runHead,
      Effect.timeoutOption(STATUS_TIMEOUT),
      Effect.map((answer): DesktopAppPresence => {
        const message = Option.getOrUndefined(Option.flatten(answer));
        return message?.type === "app-status"
          ? {
              _tag: "open",
              version: message.appVersion,
              ...(message.refuses === undefined ? {} : { refuses: message.refuses }),
            }
          : { _tag: "silent" };
      }),
      Effect.catchTags({ NotConnected: () => Effect.succeed({ _tag: "closed" } as const) }),
    );

  const find = Effect.fn("DesktopAppControl.find")(function* () {
    for (const address of addresses) {
      if (!(yield* ownedByThisUser(address, userId))) continue;
      const presence = yield* presenceAt(address.address);
      if (presence._tag !== "closed") return { address: address.address, presence };
    }
    return undefined;
  });

  return DesktopAppControl.of({
    presence: find().pipe(
      Effect.map((found): DesktopAppPresence => found?.presence ?? { _tag: "closed" }),
    ),
    requestUpdate: Effect.fn("DesktopAppControl.requestUpdate")(function* (onRestarting) {
      const fail = (reason: string) => new DesktopAppUpdateFailedError({ reason });
      const found = yield* find();
      if (found === undefined) return yield* fail("T3 Code was closed there meanwhile. Try again.");
      const restarting = yield* Deferred.make<void>();
      const stillOpen = Deferred.await(restarting).pipe(
        Effect.andThen(Effect.sleep(QUIT_TIMEOUT)),
        Effect.andThen(
          Effect.fail(fail("T3 Code there did not close to update. Restart it there.")),
        ),
      );
      const refusal = yield* send(found.address, "update-app").pipe(
        Stream.tap((message) =>
          message.type === "update-restarting"
            ? Deferred.succeed(restarting, undefined).pipe(Effect.andThen(onRestarting))
            : Effect.void,
        ),
        Stream.filter((message) => message.type === "update-refused"),
        Stream.runHead,
        Effect.catchTags({ NotConnected: () => Effect.succeedNone }),
        Effect.timeoutOrElse({
          duration: DOWNLOAD_TIMEOUT,
          orElse: () => Effect.fail(fail("T3 Code there did not finish the update in time.")),
        }),
        Effect.raceFirst(stillOpen),
      );
      if (Option.isSome(refusal)) return yield* fail(refusal.value.reason);
      if (!(yield* Deferred.isDone(restarting))) {
        return yield* fail("T3 Code there closed before it could update. Try again.");
      }
    }),
  });
});

export const layer = Layer.effect(DesktopAppControl, make);
