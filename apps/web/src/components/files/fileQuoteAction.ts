import { createContext, type RefObject, useContext, useImperativeHandle } from "react";

/** Quotes the selected lines and keeps focus in the file; false when nothing is selected. */
export type QuoteFileSelection = () => boolean;

export interface FileQuoteAction {
  readonly shortcutLabel: string | null;
  readonly quoteSelection: RefObject<QuoteFileSelection | null>;
}

/** Lets the file panel's shortcut reach the source view it shows, however deep that is mounted. */
export const FileQuoteActionContext = createContext<FileQuoteAction | null>(null);

export function useRegisterFileQuote(quote: QuoteFileSelection | null): void {
  const action = useContext(FileQuoteActionContext);
  useImperativeHandle(action?.quoteSelection ?? null, () => quote ?? (() => false));
}
