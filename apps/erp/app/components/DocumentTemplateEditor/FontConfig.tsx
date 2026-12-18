// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { DOCUMENT_FONTS } from "@carbon/documents/template";
import {
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { useEditorStore } from "./context";

/** Document body font selector (applies to the whole document). */
export function FontConfig() {
  const { t } = useLingui();
  const styleName: Record<(typeof DOCUMENT_FONTS)[number]["style"], string> = {
    Sans: t`Sans`,
    Serif: t`Serif`,
    Mono: t`Mono`
  };
  const settings = useEditorStore((s) => s.settings);
  const setSetting = useEditorStore((s) => s.setSetting);

  return (
    <div className="flex flex-col gap-1.5">
      <Label>
        <Trans>Body font</Trans>
      </Label>
      <Select
        value={settings.fontFamily}
        onValueChange={(v) =>
          setSetting("fontFamily", v as typeof settings.fontFamily)
        }
      >
        <SelectTrigger>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {DOCUMENT_FONTS.map((f) => (
            <SelectItem key={f.value} value={f.value}>
              <span className="flex w-full items-center justify-between gap-3">
                <span>{f.label}</span>
                <span className="text-xs text-muted-foreground">
                  {styleName[f.style]}
                </span>
              </span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <p className="text-xs text-muted-foreground">
        <Trans>Applies to the whole document.</Trans>
      </p>
    </div>
  );
}
