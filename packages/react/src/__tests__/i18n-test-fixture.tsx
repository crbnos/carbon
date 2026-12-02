// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createRequire } from "node:module";
import { I18nProvider } from "@lingui/react";
import type { ComponentProps, ReactNode } from "react";

type I18n = ComponentProps<typeof I18nProvider>["i18n"];

// This package depends on @lingui/react alone; the core is its dependency.
const requireFromLinguiReact = createRequire(
  createRequire(import.meta.url).resolve("@lingui/react")
);
const { setupI18n } = requireFromLinguiReact("@lingui/core") as {
  setupI18n: (options: {
    locale: string;
    messages: Record<string, Record<string, string>>;
  }) => I18n;
};

/** English, as the source text says it. */
export const english = setupI18n({ locale: "en", messages: { en: {} } });

export function English({ children }: { children: ReactNode }) {
  return <I18nProvider i18n={english}>{children}</I18nProvider>;
}
