import type { M } from "gt-react";
import { msg } from "gt-react";

import type { LinkPairBlock } from "./machineLinks";

/** Why a link from one machine to another was left as it is. `to` is the one it would reach. */
export function blockText(block: LinkPairBlock, to: string, resolve: M): string {
  switch (block) {
    case "offline":
      return resolve(msg("Off now. It is linked when this app reaches it."));
    case "limited":
      return resolve(msg("Has a limited link, which stays as it is."));
    case "not_full":
      return resolve(msg("This app may not change access there."));
    case "cannot_link":
      return resolve(
        msg("Can't be linked: update T3 Code there, or its organization does not allow it."),
      );
    case "no_address":
      return resolve(
        msg`${{ machine: to }} has no safe address others can reach. Turn on Tailscale there.`,
      );
  }
}
