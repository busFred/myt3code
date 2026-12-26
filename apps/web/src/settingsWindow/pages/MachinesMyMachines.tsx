import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react";

import { useSettingsWindowLocation } from "../location";
import { AddMachineScreen } from "../machines/AddMachineScreen";
import { AddressesScreen } from "../machines/AddressesScreen";
import { ClientScreen } from "../machines/ClientScreen";
import { ConfirmMineScreen } from "../machines/ConfirmMineScreen";
import { MachineListSection } from "../machines/MachineListSection";
import { MachineScreen } from "../machines/MachineScreen";
import { MachinesOtherSections } from "../machines/MachinesOtherSections";
import { PhoneScreen } from "../machines/PhoneScreen";
import {
  OpenRemovalScreen,
  RemoveClientScreen,
  RemoveComputerScreen,
  RemoveLinkScreen,
} from "../machines/RemoveScreen";
import { ShareWorkScreen } from "../machines/ShareWorkScreen";
import { WhyScreen } from "../machines/WhyScreen";
import { AddButton } from "../ui/AddButton";
import { Page } from "../ui/Page";

export default function MachinesMyMachines() {
  const gt = useGT();
  const { screen, openScreen } = useSettingsWindowLocation();
  const item = screen?.item;
  const machine = item === undefined ? undefined : EnvironmentId.make(item);
  switch (screen?.name) {
    case "machine":
      if (machine !== undefined) return <MachineScreen environmentId={machine} />;
      break;
    case "addresses":
      if (machine !== undefined) return <AddressesScreen environmentId={machine} />;
      break;
    case "why":
      if (machine !== undefined) return <WhyScreen environmentId={machine} />;
      break;
    case "remove":
      if (machine !== undefined) return <RemoveComputerScreen environmentId={machine} />;
      break;
    case "client":
      if (item !== undefined) return <ClientScreen id={item} />;
      break;
    case "remove-client":
      if (item !== undefined) return <RemoveClientScreen id={item} />;
      break;
    case "remove-link":
      if (item !== undefined) return <RemoveLinkScreen name={item} />;
      break;
    case "removal":
      if (item !== undefined) return <OpenRemovalScreen id={item} />;
      break;
    case "add":
      return <AddMachineScreen />;
    case "phone":
      return <PhoneScreen client={item} />;
    case "confirm":
      return <ConfirmMineScreen added={machine} />;
    case "share-work":
      return <ShareWorkScreen />;
  }
  return (
    <Page
      id="machines-list"
      action={<AddButton label={gt`Add a machine or phone`} onClick={() => openScreen("add")} />}
    >
      <MachineListSection />
      <MachinesOtherSections />
    </Page>
  );
}
