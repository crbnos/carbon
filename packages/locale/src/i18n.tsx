// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { type I18n, type Messages, setupI18n } from "@lingui/core";
import { compileMessage } from "@lingui/message-utils/compileMessage";
import { I18nProvider as LinguiProvider } from "@lingui/react";
import { type ReactNode, useMemo } from "react";
import { resolveLanguage } from "./config";

/**
 * The only way to make a Lingui runtime. In production Lingui compiles no
 * message at runtime unless told to, so a string missing from the catalog
 * would show its source, `Delete {name}?`, to the user.
 */
export function createI18n(language: string, catalog: Messages): I18n {
  const i18n = setupI18n();
  i18n.setMessagesCompiler(compileMessage);
  i18n.load(language, catalog);
  i18n.activate(language);
  return i18n;
}

type LocaleProviderProps = {
  locale?: string | null;
  catalog?: Messages;
  children: ReactNode;
};

export function LocaleProvider({
  locale,
  catalog,
  children
}: LocaleProviderProps) {
  const language = resolveLanguage(locale);

  const i18n = useMemo(
    () => createI18n(language, catalog ?? {}),
    [catalog, language]
  );

  return <LinguiProvider i18n={i18n}>{children}</LinguiProvider>;
}
