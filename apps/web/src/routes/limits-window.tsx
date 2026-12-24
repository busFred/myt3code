import { createFileRoute, redirect } from "@tanstack/react-router";

import { LimitsWindow } from "../limitsWindow/LimitsWindow";

export const Route = createFileRoute("/limits-window")({
  beforeLoad: ({ context }) => {
    if (
      context.authGateState.status !== "authenticated" &&
      context.authGateState.status !== "hosted-static"
    ) {
      throw redirect({ to: "/pair", replace: true });
    }
  },
  component: () => <LimitsWindow />,
});
