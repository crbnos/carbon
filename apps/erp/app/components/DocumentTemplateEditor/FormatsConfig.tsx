// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  type DocumentFormats,
  mergeFormatOverrides,
  withFormatOverrides
} from "@carbon/documents/utils";
import {
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue
} from "@carbon/react";
import { useLingui } from "@lingui/react/macro";
import { useId } from "react";
import {
  type FormatOption,
  useDocumentFormatOptions
} from "~/hooks/useDocumentFormatOptions";
import { useEditorStore } from "./context";
import { ReadOnlyWhenLocked } from "./ReadOnlyWhenLocked";

/**
 * The language, date format and number format this template or document prints
 * with. Each follows the level above until it is set here.
 */
export function FormatsConfig() {
  const { t } = useLingui();
  const company = useEditorStore((s) => s.companyFormats);
  const own = useEditorStore((s) => s.settings.formats);
  const document = useEditorStore((s) => s.document);
  const setSetting = useEditorStore((s) => s.setSetting);

  // A document's draft starts as its template's settings, so a value equal to
  // the template's is one it follows.
  const template = document?.template.settings.formats;
  const above = withFormatOverrides(company, template);
  const options = useDocumentFormatOptions(
    withFormatOverrides(company, own).language
  );
  const followed = (example: string) =>
    document ? t`Follow template (${example})` : t`Follow company (${example})`;

  const field = <K extends keyof DocumentFormats>(key: K, label: string) => (
    <FormatSelect
      label={label}
      options={options[key]}
      value={own?.[key] === template?.[key] ? undefined : own?.[key]}
      above={above[key]}
      followed={followed}
      onChange={(value) =>
        setSetting(
          "formats",
          mergeFormatOverrides(own, { [key]: value ?? template?.[key] })
        )
      }
    />
  );

  return (
    <ReadOnlyWhenLocked>
      <div className="flex flex-col gap-3">
        {field("language", t`Language`)}
        {field("dateFormat", t`Date format`)}
        {field("numberFormat", t`Number format`)}
      </div>
    </ReadOnlyWhenLocked>
  );
}

/** Radix refuses an empty item value. */
const FOLLOW = "follow";

function FormatSelect<T extends string>({
  label,
  options,
  value,
  above,
  followed,
  onChange
}: {
  label: string;
  options: FormatOption<T>[];
  /** Undefined follows the level above. */
  value: T | undefined;
  /** What prints while this follows the level above. */
  above: T;
  followed: (example: string) => string;
  onChange: (value: T | undefined) => void;
}) {
  const id = useId();
  const example = options.find((option) => option.value === above)?.label ?? "";
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Select
        value={value ?? FOLLOW}
        onValueChange={(next) =>
          onChange(options.find((option) => option.value === next)?.value)
        }
      >
        <SelectTrigger id={id} aria-label={label}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={FOLLOW}>{followed(example)}</SelectItem>
          <SelectSeparator />
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
