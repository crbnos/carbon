// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";

/** One version of the item's method, as the route reads them. */
export type MethodVersion = { id: string; version: number; status: string };

/** The picker's value for a version made from the edited one before the merge. */
export const NEW_VERSION = "new";

/** The version a new one takes: one past the highest. */
export function nextVersion(versions: readonly MethodVersion[]): number {
  let highest = 0;
  for (const v of versions) if (v.version > highest) highest = v.version;
  return highest + 1;
}

/**
 * Where an approver merges an item's change: one of its Draft versions, or a
 * new version copied from the one being edited. The server refuses any other.
 */
export function TargetVersionPicker({
  versions,
  value,
  onChange,
  isDisabled
}: {
  versions: readonly MethodVersion[];
  value: string;
  onChange: (value: string) => void;
  isDisabled?: boolean;
}) {
  const { t } = useLingui();
  const next = nextVersion(versions);
  return (
    <Select value={value} onValueChange={onChange} disabled={isDisabled}>
      <SelectTrigger aria-label={t`Merge into`} className="w-56">
        <SelectValue placeholder={t`Choose a version`} />
      </SelectTrigger>
      <SelectContent>
        {versions
          .filter((v) => v.status === "Draft")
          .map((v) => (
            <SelectItem key={v.id} value={v.id}>
              <Trans>Version {v.version} · Draft</Trans>
            </SelectItem>
          ))}
        <SelectItem value={NEW_VERSION}>
          <Trans>New version {next}</Trans>
        </SelectItem>
      </SelectContent>
    </Select>
  );
}
