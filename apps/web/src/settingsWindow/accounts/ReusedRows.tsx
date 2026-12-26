import { type Msg, msg, useMessages } from "gt-react";
import { Children, cloneElement, isValidElement, type ReactNode } from "react";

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
  string,
  { readonly name: Msg | string; readonly help: Msg | string }
> = new Map([
  ["Command", { name: msg("Program file"), help: msg("T3 Code takes care of it.") }],
  ["Config folder", { name: msg("Settings folder"), help: msg("Shared by your Codex accounts.") }],
  [
    "Account folder",
    {
      name: msg("Separate sign-in folder"),
      help: msg("Keeps a second account apart, but shares the rest."),
    },
  ],
  ["Arguments", { name: msg("Options"), help: msg("One per row, in this order.") }],
  [
    "Environment variables",
    { name: msg("Your variables"), help: msg("Such as a key or an address.") },
  ],
]);

/** The text of a title, also of one with a saved mark behind it. */
function titleText(title: ReactNode): string | undefined {
  if (typeof title === "string") return title;
  if (!isValidElement<{ readonly children?: ReactNode }>(title)) return undefined;
  return titleText(Children.toArray(title.props.children)[0]);
}

/** The title with its text replaced, and what else it holds left as it is. */
function withTitleText(title: ReactNode, text: string): ReactNode {
  if (!isValidElement<{ readonly children?: ReactNode }>(title)) return text;
  const [first, ...rest] = Children.toArray(title.props.children);
  return cloneElement(title, undefined, withTitleText(first, text), ...rest);
}

function ReusedRow({
  title: ownTitle,
  description: ownDescription,
  status,
  control,
  managed,
  children,
}: SettingsRowParts) {
  const m = useMessages();
  const words = PLAIN_WORDS.get(titleText(ownTitle) ?? "");
  const title = words ? withTitleText(ownTitle, m(words.name)) : ownTitle;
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
