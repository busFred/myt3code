import { randomUUID } from "~/lib/utils";

/** Things a settings window asks of the window that shows the app. */
export type MainWindowRequest =
  | { readonly kind: "open"; readonly href: string }
  | { readonly kind: "choose-updates" }
  | { readonly kind: "add-project" };

type Message =
  | { readonly step: "ask"; readonly id: string }
  | { readonly step: "here"; readonly id: string; readonly by: string }
  | {
      readonly step: "do";
      readonly id: string;
      readonly to: string;
      readonly request: MainWindowRequest;
    };

const CHANNEL = "t3code:main-window";
const ANSWER_MS = 400;

/**
 * Lets one open main window, a desktop window or a browser tab, do something and brings it to
 * the front. Resolves false when none answers.
 */
export function askMainWindow(request: MainWindowRequest): Promise<boolean> {
  const id = randomUUID();
  const channel = new BroadcastChannel(CHANNEL);
  return new Promise<boolean>((resolve) => {
    const timer = window.setTimeout(() => finish(false), ANSWER_MS);
    const finish = (answered: boolean) => {
      window.clearTimeout(timer);
      channel.close();
      resolve(answered);
    };
    channel.addEventListener("message", ({ data }: MessageEvent<Message>) => {
      if (data.step !== "here" || data.id !== id) return;
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a BroadcastChannel has no target origin
      channel.postMessage({ step: "do", id, to: data.by, request } satisfies Message);
      void window.desktopBridge?.revealWindow();
      if (window.opener instanceof Object) window.opener.focus?.();
      finish(true);
    });
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a BroadcastChannel has no target origin
    channel.postMessage({ step: "ask", id } satisfies Message);
  });
}

/** Opens a place of the app in a main window, or in a new tab when there is none. */
export async function openInMainWindow(href: string): Promise<void> {
  if (await askMainWindow({ kind: "open", href })) return;
  window.open(href, "_blank");
}

export function answerSettingsWindows(run: (request: MainWindowRequest) => void): () => void {
  const by = randomUUID();
  const channel = new BroadcastChannel(CHANNEL);
  channel.addEventListener("message", ({ data }: MessageEvent<Message>) => {
    if (data.step === "ask") {
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a BroadcastChannel has no target origin
      channel.postMessage({ step: "here", id: data.id, by } satisfies Message);
    } else if (data.step === "do" && data.to === by) {
      run(data.request);
    }
  });
  return () => channel.close();
}
