import { T, useGT } from "gt-react";
import type { ReactNode } from "react";

import { Alert, AlertAction, AlertDescription, AlertTitle } from "~/components/ui/alert";

import { useSettingsWindowLocation } from "../location";
import { ButtonControl } from "../ui/controls";

/** Says what is not shared, with the way to the list of the user's machines. */
export function WhoseMachines({
  title,
  className,
  children,
}: {
  readonly title: ReactNode;
  readonly className?: string;
  readonly children: ReactNode;
}) {
  const { go } = useSettingsWindowLocation();
  return (
    <Alert role="status" className={className}>
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>{children}</AlertDescription>
      <AlertAction>
        <ButtonControl
          onClick={() => go({ page: "machines-list", screens: [{ name: "confirm" }] })}
        >
          <T>Look through</T>
        </ButtonControl>
      </AlertAction>
    </Alert>
  );
}

export function SettingsStayHere({ className }: { readonly className?: string }) {
  const gt = useGT();
  return (
    <WhoseMachines
      title={gt`Settings are only saved on this machine`}
      {...(className === undefined ? {} : { className })}
    >
      <T>Say which machines are yours, once, and they share them.</T>
    </WhoseMachines>
  );
}
