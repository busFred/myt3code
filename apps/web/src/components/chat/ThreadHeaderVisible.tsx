import { use, useState, type ReactNode } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";
import { observeResize } from "../../lib/observeResize";
import { cn } from "../../lib/utils";
import { HiddenThreadContext } from "./backgroundThread";

export function ThreadHeaderVisible({
  children,
  className,
}: {
  children: ReactNode;
  className: string;
}) {
  const hiddenThread = use(HiddenThreadContext);
  const [visible, setVisible] = useState(false);
  const observe = useStableCallback((element: HTMLDivElement) =>
    observeResize(element, ([entry]) => setVisible((entry?.contentRect.width ?? 0) > 0)),
  );
  return (
    <div ref={observe} className={cn("hidden min-w-px shrink-0", className)}>
      {visible && !hiddenThread ? children : null}
    </div>
  );
}
