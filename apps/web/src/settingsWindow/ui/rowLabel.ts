import { createContext, use } from "react";

/** Ids of the row's name and help line, so a control inside the row is named by them. */
export const RowLabelContext = createContext<{
  readonly nameId: string;
  readonly helpId: string | undefined;
} | null>(null);

export function useRowLabel(label: string | undefined) {
  const row = use(RowLabelContext);
  if (label !== undefined) return { "aria-label": label };
  return row === null ? {} : { "aria-labelledby": row.nameId, "aria-describedby": row.helpId };
}
