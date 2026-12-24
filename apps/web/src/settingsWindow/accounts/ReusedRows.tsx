import { type Msg, msg, useMessages } from "gt-react";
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

/**
 * Plain words for rows whose text is fixed inside the reused part, by the title they have there.
 * A title that is not here, also after upstream renames one, keeps its own text.
 */
const PLAIN_WORDS: ReadonlyMap<
  ReactNode,
  { readonly name: Msg | string; readonly help: Msg | string }
> = new Map([
  ["Installation", { name: msg("Program"), help: msg("T3 Code can install it for you.") }],
  ["Binary path", { name: msg("Program file"), help: msg("T3 Code takes care of it.") }],
  [
    "CODEX_HOME path",
    { name: msg("Settings folder"), help: msg("Shared by your Codex accounts.") },
  ],
  [
    "Shadow home path",
    {
      name: msg("Separate sign-in folder"),
      help: msg("Keeps a second account apart, but shares the rest."),
    },
  ],
  ["Arguments", { name: msg("Options"), help: msg("One per row, in this order.") }],
  ["Variables", { name: msg("Your variables"), help: msg("Such as a key or an address.") }],
]);

function ReusedRow({
  title: ownTitle,
  description: ownDescription,
  status,
  control,
  managed,
  children,
}: SettingsRowParts) {
  const m = useMessages();
  const words = PLAIN_WORDS.get(ownTitle);
  const title = words ? m(words.name) : ownTitle;
  const description = words ? m(words.help) : ownDescription;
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
