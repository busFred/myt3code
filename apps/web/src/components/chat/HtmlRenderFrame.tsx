import type { AssetResource } from "@t3tools/contracts/assets";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  HTML_RENDER_COLUMN_WIDTH,
  HTML_RENDER_FULLSCREEN_PARAM,
  HTML_RENDER_SELECTION_PARAM,
  htmlRenderFileName,
  htmlRenderFitHeight,
  type HtmlRenderReference,
} from "@t3tools/shared/htmlRender";
import { T, useGT, Var } from "gt-react";
import { Maximize2Icon } from "lucide-react";
import { type ComponentProps, useEffect, useState } from "react";

import { useAssetUrlRefresh } from "~/assets/assetUrls";
import { useLongLivedAssetUrl } from "~/assets/longLivedAssetUrls";
import { useOpenAssetUrlState } from "~/assets/openAssetUrl";

import { HtmlRenderDocument } from "../files/BrowserDocumentFrame";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { readRenderHeights, rememberRenderHeight, renderHeightKey } from "./htmlRenderHeights";
import { HtmlRenderDialog } from "./HtmlRenderDialog";
import { observeResize } from "~/lib/observeResize";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useTimelineRowState } from "./timelineRowState";

const MIN_URL_LIFE_MS = 5 * 60_000;

function previewSrc(url: string, fullscreen: boolean) {
  const src = new URL(url, window.location.href);
  src.searchParams.set(HTML_RENDER_SELECTION_PARAM, "");
  if (fullscreen) src.searchParams.set(HTML_RENDER_FULLSCREEN_PARAM, "");
  return src.href;
}

/** The full-screen page. One that a dropped connection left unfinished loads again afterwards. */
function ExpandedHtmlRender(
  props: Omit<ComponentProps<typeof HtmlRenderDialog>, "onComplete"> & {
    readonly environmentId: EnvironmentId;
    readonly resource: AssetResource;
  },
) {
  const { environmentId, resource, ...dialog } = props;
  const { assetUrl, reconnects } = useOpenAssetUrlState(environmentId, resource);
  const [page, setPage] = useState({ src: props.src, reconnects });
  const [completeSrc, setCompleteSrc] = useState<string | null>(null);
  if (page.reconnects !== reconnects && page.src !== completeSrc && assetUrl._tag === "Success") {
    setPage({ src: previewSrc(assetUrl.url, true), reconnects });
  }
  return (
    <HtmlRenderDialog {...dialog} src={page.src} onComplete={() => setCompleteSrc(page.src)} />
  );
}

const RUNNING_ELEMENTS =
  "input,select,textarea,button,details,dialog,video,audio,iframe,object,embed,[contenteditable],[popover]";
const staticPages = new Map<string, Promise<boolean>>();

/** Whether a page only shows something: no script of its own, and nothing a reader can change. */
async function readIsStatic(src: string): Promise<boolean> {
  const response = await fetch(src);
  if (!response.ok) throw new Error(`Reading the page failed with status ${response.status}.`);
  const page = new DOMParser().parseFromString(await response.text(), "text/html");
  const ownScript = page.querySelector("#t3-theme ~ script");
  return (
    [...page.querySelectorAll("script")].every((script) => script === ownScript) &&
    page.querySelector(RUNNING_ELEMENTS) === null &&
    [...page.querySelectorAll("*")].every((element) =>
      element.getAttributeNames().every((name) => !name.startsWith("on")),
    )
  );
}

function isStaticPage(attachmentId: string, src: string): Promise<boolean> {
  const known = staticPages.get(attachmentId);
  if (known) return known;
  const reading = readIsStatic(src).catch(() => {
    staticPages.delete(attachmentId);
    return false;
  });
  staticPages.set(attachmentId, reading);
  return reading;
}

export function HtmlRenderFrame(props: {
  readonly onAskInSideChat?: ((text: string) => boolean) | undefined;
  readonly onCite?: ((text: string) => boolean) | undefined;
  readonly environmentId: EnvironmentId;
  readonly htmlRender: HtmlRenderReference;
  readonly threadRef: ScopedThreadRef | undefined;
  readonly onFullscreenChange?: (fullscreen: boolean) => void;
  /**
   * With several columns a page at a seam is mounted twice. Copies of a static page all show it;
   * any other runs only in the copy that `runs`, as two would each keep their own state.
   */
  readonly copies: "one" | "runs" | "waits";
}) {
  const gt = useGT();
  const { attachmentId, title } = props.htmlRender;
  const [width, setWidth] = useState(HTML_RENDER_COLUMN_WIDTH);
  const observeBox = (box: HTMLDivElement) => {
    setWidth(box.clientWidth);
    return observeResize(box, ([entry]) => {
      if (entry) setWidth(entry.contentRect.width);
    });
  };
  const [contentHeight, setContentHeight] = useTimelineRowState<number | undefined>(
    "page-height",
    undefined,
  );
  const [isStatic, setIsStatic] = useTimelineRowState("page-static", false);
  const [remembered] = useState(readRenderHeights);
  const knownHeight =
    contentHeight ?? remembered.get(renderHeightKey(props.environmentId, attachmentId, width));
  const height = htmlRenderFitHeight(props.htmlRender, width, knownHeight);
  const fileName = htmlRenderFileName(title);
  const resource = {
    _tag: "attachment" as const,
    attachmentId,
    fileName,
    mimeType: "text/html",
    disposition: "inline" as const,
  };
  // The frame keeps the first URL it loads, so later mints do not reload the page.
  const [loaded, setLoaded] = useState<{ src: string; expiresAt: number } | null>(null);
  const assetUrl = useLongLivedAssetUrl(loaded === null ? props.environmentId : null, resource);
  if (loaded === null && assetUrl._tag === "Success") {
    setLoaded({ src: assetUrl.url, expiresAt: assetUrl.expiresAt });
  }
  const src = loaded?.src ?? null;
  const mayRepeat = props.copies !== "one";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the page's file to learn whether showing it twice is safe
  useEffect(() => {
    if (!mayRepeat || src === null) return;
    let left = false;
    void isStaticPage(attachmentId, src).then((result) => {
      if (!left) setIsStatic(result);
    });
    return () => {
      left = true;
    };
  }, [attachmentId, mayRepeat, setIsStatic, src]);
  const failed = loaded === null && assetUrl._tag === "Failure";
  const refresh = useAssetUrlRefresh(props.environmentId, resource);
  const [expandedSrc, setExpandedSrc] = useState<string | null>(null);
  const { onFullscreenChange } = props;
  // Tied to the viewer's lifetime: unmounting while expanded must still release
  // the timeline's follow pin, which a close handler alone never reaches.
  const expanded = expandedSrc !== null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- holds the parent's fullscreen pin while expanded and releases it on collapse or unmount
  useEffect(() => {
    if (!expanded) return;
    onFullscreenChange?.(true);
    return () => onFullscreenChange?.(false);
  }, [expanded, onFullscreenChange]);

  if (props.copies === "waits" && !isStatic && !expanded) {
    return (
      <div
        ref={observeBox}
        className="flex items-center justify-center rounded-lg border border-dashed border-border px-3 text-center text-muted-foreground text-xs"
        style={{ height }}
      >
        <T>This page is open in the column beside this one.</T>
      </div>
    );
  }
  return (
    <div ref={observeBox} className="group/html-render relative" style={{ height }}>
      {src !== null ? (
        <>
          <HtmlRenderDocument
            src={previewSrc(src, false)}
            title={title}
            threadRef={props.threadRef}
            onAskInSideChat={props.onAskInSideChat}
            onCite={props.onCite}
            className="block size-full"
            containScroll
            awaitingHeight={knownHeight === undefined}
            onContentHeight={(displayHeight, measured) => {
              // Older published pages only send a height.
              rememberRenderHeight(
                renderHeightKey(props.environmentId, attachmentId, measured.width ?? width),
                measured.height,
              );
              setContentHeight(displayHeight);
            }}
            onFullscreenChange={onFullscreenChange}
          />
          <div className="absolute end-2 top-2 flex gap-1 opacity-0 transition-opacity duration-150 focus-within:opacity-100 group-hover/html-render:opacity-100 pointer-coarse:opacity-100">
            <SharedTooltipTrigger
              render={
                <Button
                  aria-label={gt`Open full screen`}
                  size="icon-xs"
                  variant="glass"
                  onClick={async () => {
                    const url =
                      loaded !== null && loaded.expiresAt - Date.now() > MIN_URL_LIFE_MS
                        ? src
                        : await refresh().catch(() => null);
                    if (url !== null) {
                      setExpandedSrc(previewSrc(url, true));
                    } else
                      toastManager.add({
                        type: "error",
                        title: gt`Page unavailable`,
                        description: gt`Reconnect to the environment and try again.`,
                      });
                  }}
                />
              }
              label={
                <>
                  <T>Open full screen</T>
                </>
              }
              side="left"
            >
              <Maximize2Icon className="size-3.5" />
            </SharedTooltipTrigger>
          </div>
          {expandedSrc !== null ? (
            <ExpandedHtmlRender
              environmentId={props.environmentId}
              resource={resource}
              src={expandedSrc}
              htmlRender={props.htmlRender}
              threadRef={props.threadRef}
              onAskInSideChat={props.onAskInSideChat}
              onCite={props.onCite}
              onClose={() => setExpandedSrc(null)}
            />
          ) : null}
        </>
      ) : failed ? (
        <p className="flex size-full items-center justify-center text-muted-foreground text-xs">
          <T>
            Unable to load <Var>{title}</Var>
          </T>
        </p>
      ) : null}
    </div>
  );
}
