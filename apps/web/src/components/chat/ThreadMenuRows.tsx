import type { ContextMenuItem } from "@t3tools/contracts/ipc";
import { useGT } from "gt-react";
import { createContext, Fragment, use, useState } from "react";

import type { useThreadActionMenu } from "~/hooks/useThreadActionMenu";
import { THREAD_ACTION_SHORTCUTS, type ThreadActionMenuId } from "../threadActionMenu.logic";
import { ToolbarMenuContext } from "../ToolbarOverflow";
import {
  MenuCheckboxItem,
  MenuItem,
  MenuItemDetail,
  MenuItemLabel,
  MenuSeparator,
  MenuShortcut,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
} from "../ui/menu";

type ReadMenu = ReturnType<typeof useThreadActionMenu>["readMenu"];

/** The header's thread menu, with the rename its title offers. */
export const HeaderThreadMenuContext = createContext<ReadMenu>(() => null);

/** The thread's menu as rows of the header's ⋯ menu, read when that menu opens. */
export function ThreadMenuRows() {
  const gt = useGT();
  const readMenu = use(HeaderThreadMenuContext);
  const toolbarMenu = use(ToolbarMenuContext);
  const [menu] = useState(() => readMenu({ ofOpenTab: true }));
  if (!menu) return <MenuItem disabled>{gt`This thread has not loaded yet.`}</MenuItem>;
  return (
    <>
      {menu.items[0]?.id === "find" ? null : <MenuSeparator className="first:hidden" />}
      <Rows
        items={menu.items}
        // Closing gives the focus back to ⋯, which would end a rename that has begun.
        onSelect={(id) => toolbarMenu?.afterClose(() => void menu.run(id))}
      />
    </>
  );
}

function Rows({
  items,
  onSelect,
}: {
  items: ReadonlyArray<ContextMenuItem<ThreadActionMenuId>>;
  onSelect: (id: ThreadActionMenuId) => void;
}) {
  return items.map((item, index) => {
    const isShortcut = item.id === "find" || THREAD_ACTION_SHORTCUTS[item.id] !== undefined;
    const Detail = isShortcut ? MenuShortcut : MenuItemDetail;
    return (
      <Fragment key={item.id}>
        {item.separatorBefore && index > 0 ? <MenuSeparator /> : null}
        {item.children ? (
          <MenuSub>
            <MenuSubTrigger disabled={item.disabled}>
              <MenuItemLabel>{item.label}</MenuItemLabel>
            </MenuSubTrigger>
            <MenuSubPopup>
              <Rows items={item.children} onSelect={onSelect} />
            </MenuSubPopup>
          </MenuSub>
        ) : item.checked !== undefined ? (
          <MenuCheckboxItem
            checked={item.checked}
            disabled={item.disabled}
            closeOnClick
            onClick={() => onSelect(item.id)}
          >
            {item.label}
          </MenuCheckboxItem>
        ) : (
          <MenuItem
            disabled={item.disabled}
            variant={item.destructive ? "destructive" : "default"}
            onClick={() => onSelect(item.id)}
          >
            <MenuItemLabel>{item.label}</MenuItemLabel>
            {item.detail ? <Detail>{item.detail}</Detail> : null}
          </MenuItem>
        )}
      </Fragment>
    );
  });
}
