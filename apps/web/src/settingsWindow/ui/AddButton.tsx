import { T } from "gt-react";
import type { ComponentProps } from "react";

import { Button } from "~/components/ui/button";

/** The one "Add" of a page with a list, for `Page`'s `action`. `label` says what it adds. */
export function AddButton({
  label,
  ...props
}: { readonly label: string } & Omit<
  ComponentProps<typeof Button>,
  "children" | "aria-label" | "title" | "size" | "variant"
>) {
  return (
    <Button size="sm" aria-label={label} title={label} {...props}>
      <T>Add</T>
    </Button>
  );
}
