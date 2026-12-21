// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { DocumentTheme } from "@carbon/documents/template";
import { documentThemeColors } from "@carbon/documents/template";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { ColorPicker } from "~/components/ColorPicker";
import { useEditorStore } from "./context";

const SWATCHES: Record<
  keyof DocumentTheme,
  { label: MessageDescriptor; hint: MessageDescriptor }
> = {
  accent: { label: msg`Accent`, hint: msg`Line-items header bar` },
  accentForeground: {
    label: msg`Accent text`,
    hint: msg`Text on the accent bar`
  },
  heading: {
    label: msg`Headings`,
    hint: msg`Section titles (BILL TO, NOTES…)`
  },
  text: { label: msg`Body text`, hint: msg`Addresses, values, item details` }
};

export function ThemeConfig() {
  const { i18n } = useLingui();
  const documentType = useEditorStore((s) => s.documentType);
  const theme = useEditorStore((s) => s.theme);
  const setThemeColor = useEditorStore((s) => s.setThemeColor);
  const keys = documentThemeColors(documentType);

  if (keys.length === 0) return null;

  return (
    <div className="flex flex-col gap-3">
      {keys.map((key) => (
        <div key={key} className="flex flex-col gap-1.5">
          <div className="flex flex-col">
            <span className="text-sm">{i18n._(SWATCHES[key].label)}</span>
            <span className="text-xs text-muted-foreground">
              {i18n._(SWATCHES[key].hint)}
            </span>
          </div>
          <ColorPicker
            value={theme[key]}
            onChange={(value) => setThemeColor(key, value)}
          />
        </div>
      ))}
    </div>
  );
}

/** Whether any theme color applies to this document (gates the Colors tab). */
export function hasThemeColors(
  documentType: Parameters<typeof documentThemeColors>[0]
): boolean {
  return documentThemeColors(documentType).length > 0;
}
