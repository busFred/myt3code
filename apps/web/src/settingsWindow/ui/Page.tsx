import { useMessages } from "gt-react";
import type { ReactNode } from "react";

import { type SettingsPageId, settingsPageDefinition } from "../registry";
import { useSettingsSearch } from "../searchContext";

/** A page of the settings window. `action` is the button at the top right, such as `AddButton`. */
export function Page({
  id,
  action,
  children,
}: {
  readonly id: SettingsPageId;
  readonly action?: ReactNode;
  readonly children?: ReactNode;
}) {
  const m = useMessages();
  if (useSettingsSearch()) return children;
  return (
    <>
      <PageHeading title={m(settingsPageDefinition(id).name)} action={action} />
      {children}
    </>
  );
}

export function PageHeading({
  title,
  action,
}: {
  readonly title: ReactNode;
  readonly action?: ReactNode;
}) {
  return (
    <div className="flex min-h-7 items-center justify-between gap-3 [&+[data-slot=setting-list-row]]:mt-3">
      <h1 className="min-w-0 truncate text-xl leading-6.5 font-semibold">{title}</h1>
      {action}
    </div>
  );
}
