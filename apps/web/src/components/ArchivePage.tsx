import { T, useGT } from "gt-react";

import { AppRouteModal, AppRouteModalClose } from "./AppRouteModal";
import { ArchivedThreadsPanel } from "./settings/ArchivedThreadsPanel";
import { SettingsScopeProvider } from "./settings/SettingsScopeContext";

const NO_SCOPE = {};
const keepScope = () => undefined;

export function ArchivePage() {
  const gt = useGT();
  return (
    <AppRouteModal label={gt`Archive`}>
      <header className="flex h-12 shrink-0 items-center gap-3 border-b ps-5 pe-2">
        <h1 className="text-base font-semibold">
          <T>Archive</T>
        </h1>
        <div className="ms-auto">
          <AppRouteModalClose />
        </div>
      </header>
      <SettingsScopeProvider search={NO_SCOPE} onChange={keepScope}>
        <ArchivedThreadsPanel />
      </SettingsScopeProvider>
    </AppRouteModal>
  );
}
