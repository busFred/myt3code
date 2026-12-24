import { initializeGT } from "gt-react";

import { DEFAULT_LOCALE } from "./locales";

// Fork: English only. A null cacheUrl keeps GT from looking for translations anywhere.
initializeGT({ defaultLocale: DEFAULT_LOCALE, locales: [DEFAULT_LOCALE], cacheUrl: null });
