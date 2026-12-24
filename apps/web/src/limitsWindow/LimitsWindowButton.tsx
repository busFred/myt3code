import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { AppWindowIcon } from "lucide-react";

import { Button } from "~/components/ui/button";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";

import { openLimitsWindow } from "./openLimits";

export function LimitsWindowButton({ size }: { readonly size: "icon-xs" | "icon-sm" }) {
  const gt = useGT();
  const navigate = useNavigate();
  return (
    <SharedTooltipTrigger
      render={
        <Button
          size={size}
          variant="ghost"
          aria-label={gt`Open limits window`}
          onClick={() => openLimitsWindow(() => void navigate({ to: "/usage" }))}
        />
      }
      label={gt`Open limits window`}
    >
      <AppWindowIcon />
    </SharedTooltipTrigger>
  );
}
