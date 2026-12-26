import { T, useGT } from "gt-react";
import { useState } from "react";

import { AppRouteModal, AppRouteModalClose } from "./AppRouteModal";
import { ArchivedThreadsPanel } from "./settings/ArchivedThreadsPanel";
import type { SettingsScopeSearch } from "./settings/settingsScope";
import { SettingsScopeProvider } from "./settings/SettingsScopeContext";

export function ArchivePage() {
  const gt = useGT();
  const [scope, setScope] = useState<SettingsScopeSearch>({});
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
      <SettingsScopeProvider search={scope} onChange={setScope}>
        <ArchivedThreadsPanel />
      </SettingsScopeProvider>
    </AppRouteModal>
  );
}
