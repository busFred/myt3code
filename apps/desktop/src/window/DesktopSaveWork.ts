import type { DesktopSaveWorkResult } from "@t3tools/contracts/desktopAppUpdate";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Electron from "electron";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import { SAVE_WORK_CHANNEL } from "../ipc/channels.ts";
import { waitingWindows } from "./preparedWindows.ts";

const ANSWER_TIMEOUT = Duration.seconds(10);

/**
 * Has every window save what the user typed before the app restarts on its own. Quitting destroys
 * the windows, so no page hears `beforeunload`, and drafts are written a moment after the typing.
 */
export class DesktopSaveWork extends Context.Service<
  DesktopSaveWork,
  {
    /** The worst answer of all windows; "failed" also when one does not answer. */
    readonly saveAll: Effect.Effect<DesktopSaveWorkResult>;
    readonly answer: (
      webContentsId: number,
      id: number,
      result: DesktopSaveWorkResult,
    ) => Effect.Effect<void>;
  }
>()("@t3tools/desktop/window/DesktopSaveWork") {}

type AskedWindow = Pick<Electron.BrowserWindow, "isDestroyed"> & {
  readonly webContents: Pick<Electron.WebContents, "id" | "isCrashed" | "send"> & {
    readonly session: Pick<Electron.Session, "flushStorageData">;
  };
};

/** @public */
export const make = (input: {
  /** Tab and workspace windows are drawn by the main window's page, so it answers for them. */
  readonly main: Effect.Effect<Option.Option<AskedWindow>>;
  readonly others: Effect.Effect<ReadonlyArray<AskedWindow>>;
}) => {
  const waiting = new Map<string, Deferred.Deferred<DesktopSaveWorkResult>>();
  let lastId = 0;

  return DesktopSaveWork.of({
    saveAll: Effect.gen(function* () {
      const id = ++lastId;
      // A crashed page has nothing left to save.
      const isAlive = (window: AskedWindow) => !window.webContents.isCrashed();
      const main = Option.filter(yield* input.main, isAlive);
      const asked = [...Option.toArray(main), ...(yield* input.others).filter(isAlive)];
      const results = yield* Effect.forEach(
        asked,
        Effect.fnUntraced(function* (window) {
          const key = `${window.webContents.id}:${id}`;
          const answered = yield* Deferred.make<DesktopSaveWorkResult>();
          waiting.set(key, answered);
          return yield* Effect.sync(() => window.webContents.send(SAVE_WORK_CHANNEL, id)).pipe(
            Effect.andThen(Deferred.await(answered)),
            Effect.timeoutOrElse({
              duration: ANSWER_TIMEOUT,
              orElse: () => Effect.succeed("failed" as const),
            }),
            Effect.ensuring(Effect.sync(() => waiting.delete(key))),
          );
        }),
        { concurrency: "unbounded" },
      );
      if (results.includes("failed")) return "failed";
      if (results.includes("unsaved")) return "unsaved";
      yield* Effect.sync(() => {
        for (const window of asked) {
          if (!window.isDestroyed()) window.webContents.session.flushStorageData();
        }
      });
      // Only the main window's page knows what the servers do that end with the app.
      return Option.isNone(main) || results.includes("working") ? "working" : "saved";
    }).pipe(Effect.withSpan("desktop.saveWork.saveAll")),
    answer: Effect.fn("desktop.saveWork.answer")(function* (webContentsId, id, result) {
      const answered = waiting.get(`${webContentsId}:${id}`);
      if (answered !== undefined) yield* Deferred.succeed(answered, result);
    }),
  });
};

export const layer = Layer.effect(
  DesktopSaveWork,
  Effect.map(ElectronWindow.ElectronWindow, ({ main, settings, limits }) =>
    make({
      main,
      // Nobody typed in a waiting window, and one that is still loading would not answer.
      others: Effect.map(Effect.all([settings, limits]), (found) =>
        found.flatMap(Option.toArray).filter((window) => !waitingWindows.has(window)),
      ),
    }),
  ),
);
