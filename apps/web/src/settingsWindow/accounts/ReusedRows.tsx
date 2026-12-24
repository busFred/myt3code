import type { ReactNode } from "react";

import {
  SettingsEditorCategory,
  SettingsRowLook,
  type SettingsRowParts,
} from "~/components/settings/SettingsEditorContext";

import { Row } from "../ui/Row";

/** Parts of the old settings pages, such as sign-in, drawn with this window's rows. */
export function ReusedRows({ children }: { readonly children: ReactNode }) {
  return (
    <SettingsEditorCategory value="agents-accounts">
      <SettingsRowLook value={drawReusedRow}>{children}</SettingsRowLook>
    </SettingsEditorCategory>
  );
}

function ReusedRow({ title, description, status, control, managed, children }: SettingsRowParts) {
  return (
    // Reused controls size themselves by the width of this container.
    <div className="@container/settings-row">
      <Row
        name={title}
        help={managed ?? description}
        control={
          managed === undefined ? (
            control
          ) : (
            <div inert className="opacity-50">
              {control}
            </div>
          )
        }
        note={
          status || children ? (
            <div className="text-muted-foreground">
              {status}
              {children}
            </div>
          ) : undefined
        }
      />
    </div>
  );
}

const drawReusedRow = (row: SettingsRowParts) => <ReusedRow {...row} />;
