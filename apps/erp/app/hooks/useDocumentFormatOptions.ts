// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  DATE_FORMATS,
  DOCUMENT_LANGUAGES,
  type DocumentFormats,
  type DocumentLanguage,
  formatDocumentDate,
  NUMBER_FORMATS
} from "@carbon/documents/utils";
import { languageNativeLabels } from "@carbon/locale";
import { useMemo } from "react";

// A day past the 12th in a month most languages shorten differently, so no two
// formats look alike.
const EXAMPLE_DATE = "2026-12-16";

export type FormatOption<T extends string> = { value: T; label: string };

/**
 * The choices for a document's language and formats. A date or number format
 * shows what it prints, in `language`.
 */
export function useDocumentFormatOptions(language: DocumentLanguage): {
  [K in keyof DocumentFormats]: FormatOption<DocumentFormats[K]>[];
} {
  return useMemo(
    () => ({
      language: DOCUMENT_LANGUAGES.map((value) => ({
        value,
        label: languageNativeLabels[value]
      })),
      dateFormat: DATE_FORMATS.map((value) => ({
        value,
        label: formatDocumentDate(EXAMPLE_DATE, { language, dateFormat: value })
      })),
      numberFormat: NUMBER_FORMATS.map((value) => ({ value, label: value }))
    }),
    [language]
  );
}
