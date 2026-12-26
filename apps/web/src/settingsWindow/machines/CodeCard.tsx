import {
  resolveDirectPairingUrl,
  resolveHostedPairingUrl,
} from "@t3tools/client-runtime/environment-access";
import { T, useGT } from "gt-react";

import { QRCodeSvg } from "~/components/ui/qr-code";
import { configuredHostedAppUrl } from "~/hostedPairing";
import { useNowSecond } from "~/hooks/useNowSecond";

import { ButtonControl, ValueText } from "../ui/controls";
import { Row } from "../ui/Row";
import type { usePairingCode } from "./usePairingCode";

/** `7F3K92QDXMPA` as `7F3K-92QD-XMPA`; every server reads it with or without the dashes. */
const grouped = (code: string) => code.match(/.{1,4}/g)?.join("-") ?? code;

/** A code to scan or type, with the address it belongs to and how long it still works. */
export function CodeCard({
  pairing,
  url,
}: {
  readonly pairing: ReturnType<typeof usePairingCode>;
  /** An address the new device can reach; undefined when there is none. */
  readonly url: string | undefined;
}) {
  const gt = useGT();
  const now = useNowSecond();
  const { state, renew } = pairing;
  if (url === undefined) {
    return (
      <Row
        name={<T>No address</T>}
        help={<T>Other devices can't reach this machine yet. Turn on Your network or Tailscale.</T>}
      />
    );
  }
  const left =
    state.status === "ready" ? Math.ceil((state.code.expiresAt.epochMilliseconds - now) / 1000) : 0;
  if (state.status !== "ready" || left <= 0) {
    return (
      <Row
        name={<T>Scan this code</T>}
        help={
          state.status === "loading"
            ? gt`Making a code…`
            : state.status === "failed"
              ? gt`Could not make a code there.`
              : gt`This code ran out.`
        }
        control={
          state.status === "loading" ? undefined : (
            <ButtonControl onClick={renew}>
              <T>New code</T>
            </ButtonControl>
          )
        }
      />
    );
  }
  const { credential } = state.code;
  const link =
    resolveHostedPairingUrl(url, credential, configuredHostedAppUrl()) ??
    resolveDirectPairingUrl(url, credential);
  const minutes = Math.floor(left / 60);
  const seconds = String(left % 60).padStart(2, "0");
  return (
    <>
      <Row
        name={<T>Scan this code</T>}
        help={gt`Works once, for ${{ time: `${minutes}:${seconds}` }}.`}
        control={
          <div data-broadcast-private className="rounded-md bg-white p-1.5">
            <QRCodeSvg value={link} size={148} level="M" marginSize={1} title={gt`Sign-in code`} />
          </div>
        }
      />
      <Row
        name={<T>Or type this</T>}
        help={<T>The address, then the code.</T>}
        control={
          <ValueText>
            <span data-broadcast-private className="block select-text">
              {url}
            </span>
            <span
              data-broadcast-private
              className="block font-mono text-foreground tabular-nums select-text"
            >
              {grouped(credential)}
            </span>
          </ValueText>
        }
      />
    </>
  );
}
