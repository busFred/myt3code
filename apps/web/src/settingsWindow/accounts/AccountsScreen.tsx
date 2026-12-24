import { useSettingsWindowLocation } from "../location";
import { AccountScreen } from "./AccountScreen";
import { AccountsPage } from "./AccountsPage";
import { AddAccountScreen } from "./AddAccountScreen";
import { AgentListScreen } from "./AgentListScreen";
import { ModelScreen } from "./ModelScreen";
import { NewAccountScreen } from "./NewAccountScreen";
import { OwnCommandScreen } from "./OwnCommandScreen";
import { parseScreenItem } from "./accountRef";
import { TextModelScreen } from "./TextModelScreen";
import { UsageSourceScreen } from "./UsageSourceScreen";
import { VariablesScreen } from "./VariablesScreen";

/** The page itself, or the screen that is open on it. */
export function AccountsScreen() {
  const { screen } = useSettingsWindowLocation();
  if (screen === null) return <AccountsPage />;
  const target = parseScreenItem(screen.item);
  switch (screen.name) {
    case "account":
      return <AccountScreen {...target} />;
    case "variables":
      return <VariablesScreen {...target} />;
    case "model":
      return <ModelScreen {...target} />;
    case "add":
      return <AddAccountScreen {...target} />;
    case "new-account":
      return <NewAccountScreen {...target} />;
    case "agent-list":
      return <AgentListScreen {...target} />;
    case "own-command":
      return <OwnCommandScreen {...target} />;
    case "text-model":
      return <TextModelScreen {...target} />;
    case "usage-source":
      return <UsageSourceScreen {...target} />;
    default:
      return <AccountsPage />;
  }
}
