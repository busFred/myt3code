import type { ComponentProps } from "react";

import type { Row } from "../ui/Row";

/** What a page adds to a row that brings its own control: the ⋯ button and the line below. */
export type RowExtras = Pick<ComponentProps<typeof Row>, "more" | "note">;
