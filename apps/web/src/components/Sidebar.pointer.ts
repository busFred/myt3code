import type { PointerEvent as ReactPointerEvent } from "react";
import { flushSync } from "react-dom";
import type { SensorProps } from "@dnd-kit/core";
import { eventDocument } from "../lib/ownerWindow";
import { isPressMove } from "../lib/pressPointer";

/** Where the pointer is in the window the press began in, and on the screen. */
export type SensorPoint = {
  readonly x: number;
  readonly y: number;
  readonly screenX: number;
  readonly screenY: number;
};

const pointOf = (event: PointerEvent): SensorPoint => ({
  x: event.clientX,
  y: event.clientY,
  screenX: event.screenX,
  screenY: event.screenY,
});

type Options = {
  distance: number;
  /** The handle is `touch-none`: the browser never scrolls with a finger that starts there. */
  touchNone?: boolean;
  onAttach: (sensor: SidebarPointerSensor) => void;
  onFinish: (started: boolean) => void;
  /** Return true to claim the move and hide this position from sorting. */
  onMove?: (point: SensorPoint) => boolean;
  /** Return true to consume the release and cancel sorting. */
  onDrop?: (point: SensorPoint) => boolean;
  commitReleasePosition?: boolean;
  /** Whether a finger lifts `active` by holding it still. Moving sooner scrolls, as elsewhere. */
  liftsOnHold?: (active: string) => boolean;
};

// A browser that scrolls with a finger takes it over after about 15px and cancels the pointer. Safari
// can send two more moves before that, also when the page was busy, so a drag waits for a few more.
const TOUCH_SLOP = 16;
const TOUCH_MOVES_BEFORE_DRAG = 4;
/** Before the browser's own long press, at about 500 ms, which would open the menu. */
const HOLD_MS = 400;

export class SidebarPointerSensor {
  static activators = [
    {
      eventName: "onPointerDown" as const,
      handler: ({ nativeEvent }: ReactPointerEvent) =>
        nativeEvent.isPrimary && nativeEvent.button === 0,
    },
  ];
  autoScrollEnabled = true;
  private phase: "pending" | "dragging" | "finished" = "pending";
  private movesPastSlop = 0;
  private readonly pointer: PointerEvent;
  private readonly document: Document;
  private readonly window: Window;
  /** Set for a finger on a row that lifts when held; it moved once it left its place. */
  private hold: { timer: number; moved: boolean } | null = null;

  constructor(private readonly props: Omit<SensorProps<Options>, "activeNode" | "context">) {
    this.pointer = props.event as PointerEvent;
    // Not dnd-kit's own lookup: it takes a node another window shows for one of this page's.
    this.document = eventDocument(this.pointer);
    this.window = this.document.defaultView ?? window;
    this.document.addEventListener("pointermove", this.move, { passive: false, capture: true });
    this.document.addEventListener("pointerup", this.end, { capture: true });
    this.document.addEventListener("pointercancel", this.pointerCancel, { capture: true });
    this.document.addEventListener("keydown", this.keydown, { capture: true });
    this.document.addEventListener("visibilitychange", this.visibilityChange);
    this.window.addEventListener("blur", this.cancel);
    this.window.addEventListener("pagehide", this.cancel);
    this.window.addEventListener("resize", this.cancel);
    this.document.addEventListener("dragstart", this.preventDefault);
    this.document.addEventListener("contextmenu", this.preventDefault);
    if (
      this.pointer.pointerType === "touch" &&
      props.options.liftsOnHold?.(String(props.active)) === true
    ) {
      this.hold = { timer: this.window.setTimeout(this.lift, HOLD_MS), moved: false };
      this.document.addEventListener("touchmove", this.keepFromScrolling, { passive: false });
      this.document.addEventListener("contextmenu", this.swallowHoldMenu, { capture: true });
    }
    props.options.onAttach(this);
    props.onPending(props.active, { distance: props.options.distance }, this.coordinates());
  }

  private coordinates = () => ({ x: this.pointer.clientX, y: this.pointer.clientY });
  private preventDefault = (event: Event) => event.preventDefault();
  private clearClickSuppression = () => {
    this.document.removeEventListener("click", this.suppressClick, { capture: true });
    this.document.removeEventListener("pointerdown", this.clearClickSuppression, { capture: true });
  };
  private suppressClick = (event: Event) => {
    event.stopPropagation();
    this.clearClickSuppression();
  };
  private lift = () => {
    if (this.phase !== "pending") return;
    this.start();
    this.props.options.onMove?.(pointOf(this.pointer));
  };
  private keepFromScrolling = (event: TouchEvent) => {
    if (this.phase === "dragging" && event.cancelable) event.preventDefault();
  };
  // The menu opens on release instead, if the finger stayed. Windows sends its own only then.
  private swallowHoldMenu = (event: Event) => {
    if (!event.isTrusted) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    this.lift();
  };
  private endHold = () => {
    this.document.removeEventListener("touchend", this.preventDefault);
    this.document.removeEventListener("contextmenu", this.swallowHoldMenu, { capture: true });
    this.document.removeEventListener("pointerdown", this.endHold, { capture: true });
  };
  private openMenu() {
    this.pointer.target?.dispatchEvent(
      new PointerEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        pointerType: this.pointer.pointerType,
        clientX: this.pointer.clientX,
        clientY: this.pointer.clientY,
      }),
    );
  }
  private clearSelection = () => this.document.getSelection()?.removeAllRanges();

  private move = (event: PointerEvent) => {
    if (this.phase === "finished" || !isPressMove(this.pointer, event)) return;
    const coordinates = pointOf(event);
    // Desktop can report release on the final move. A missed release must not apply a sweep.
    if ((event.buttons & 1) === 0) {
      if (this.phase === "pending" || this.props.options.commitReleasePosition)
        return this.end(event);
      this.props.options.onDrop?.(coordinates);
      return this.cancel();
    }
    if (this.phase === "pending" || this.hold?.moved === false) {
      const offset = {
        x: event.clientX - this.pointer.clientX,
        y: event.clientY - this.pointer.clientY,
      };
      const distance = Math.hypot(offset.x, offset.y);
      // A row that lifts when held is let go at the first real move, so the finger scrolls at once.
      const starts =
        this.pointer.pointerType === "touch" && !this.props.options.touchNone && !this.hold
          ? distance > TOUCH_SLOP && ++this.movesPastSlop > TOUCH_MOVES_BEFORE_DRAG
          : distance > this.props.options.distance;
      if (!starts) {
        if (this.phase === "dragging") return;
        this.props.onPending(
          this.props.active,
          { distance: this.props.options.distance },
          this.coordinates(),
          offset,
        );
        return;
      }
      if (this.hold) {
        if (this.phase === "pending") return this.finish(false);
        this.hold.moved = true;
      } else this.start();
    }
    if (this.phase === "dragging") {
      if (event.cancelable) event.preventDefault();
      if (this.props.options.onMove?.(coordinates) === true) return;
      this.props.onMove(coordinates);
    }
  };

  private start() {
    this.phase = "dragging";
    this.document.addEventListener("click", this.suppressClick, { capture: true });
    this.document.addEventListener("selectionchange", this.clearSelection);
    this.clearSelection();
    this.props.onStart(this.coordinates());
  }

  private end = (event: PointerEvent) => {
    if (event.pointerId !== this.pointer.pointerId) return;
    if (this.phase === "dragging" && this.hold?.moved === false) {
      this.cancel();
      this.openMenu();
      return;
    }
    if (this.phase === "dragging") {
      const point = pointOf(event);
      if (this.props.options.onDrop?.(point)) return this.cancel();
      // A fast release can beat React's last pointermove commit. Measure the release before dnd-kit ends.
      if (this.props.options.commitReleasePosition) flushSync(() => this.props.onMove(point));
    }
    this.finish(false);
  };
  private pointerCancel = (event: PointerEvent) => {
    if (event.pointerId === this.pointer.pointerId) this.cancel();
  };
  private keydown = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    // A cancelled drag claims the key so page-level Escape handlers leave it alone.
    if (this.phase === "dragging") event.preventDefault();
    this.cancel();
  };
  private visibilityChange = () => {
    if (this.document.hidden) this.cancel();
  };
  cancel = () => this.finish(true);

  private finish(cancelled: boolean) {
    if (this.phase === "finished") return;
    const aborted = this.phase === "pending";
    this.phase = "finished";
    this.document.removeEventListener("pointermove", this.move, { capture: true });
    this.document.removeEventListener("pointerup", this.end, { capture: true });
    this.document.removeEventListener("pointercancel", this.pointerCancel, { capture: true });
    this.document.removeEventListener("keydown", this.keydown, { capture: true });
    this.document.removeEventListener("visibilitychange", this.visibilityChange);
    this.window.removeEventListener("blur", this.cancel);
    this.window.removeEventListener("pagehide", this.cancel);
    this.window.removeEventListener("resize", this.cancel);
    this.document.removeEventListener("dragstart", this.preventDefault);
    this.document.removeEventListener("contextmenu", this.preventDefault);
    this.document.removeEventListener("selectionchange", this.clearSelection);
    if (this.hold) {
      this.window.clearTimeout(this.hold.timer);
      this.document.removeEventListener("touchmove", this.keepFromScrolling);
      if (aborted) this.endHold();
      else {
        // Or the browser adds a mouse press to the release, which closes the menu again.
        this.document.addEventListener("touchend", this.preventDefault, { passive: false });
        this.document.addEventListener("pointerdown", this.endHold, { capture: true });
      }
    }
    // Suppress the eventual click after cancellation; a fresh pointerdown clears suppression after
    // out-of-document release.
    if (!aborted || cancelled) {
      this.document.addEventListener("click", this.suppressClick, { capture: true });
      this.document.addEventListener("pointerdown", this.clearClickSuppression, { capture: true });
    }
    try {
      // Release the preview before dnd-kit clears transforms; end/cancel events may be omitted before first
      // layout.
      this.props.options.onFinish(!aborted);
    } finally {
      if (aborted) this.props.onAbort(this.props.active);
      if (cancelled) this.props.onCancel();
      else this.props.onEnd();
    }
  }
}
