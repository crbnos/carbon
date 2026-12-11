// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMemo } from "react";
import { useNavigate } from "react-router";
import { path } from "~/utils/path";
import MakeMethodVersionStatus from "../Item/MakeMethodVersionStatus";
import { useMethodEditorStore } from "./state/hooks";
import type { MethodVersion } from "./TargetVersionPicker";

type MakeMethodStatus = Database["public"]["Enums"]["makeMethodStatus"];

/**
 * Which of the item's method versions the page edits. Choosing another opens
 * it; the draft of the one left is saved first.
 */
export function VersionPicker({
  versions,
  current
}: {
  versions: readonly MethodVersion[];
  /** The make method shown. */
  current: string;
}) {
  const { t } = useLingui();
  const navigate = useNavigate();
  const store = useMethodEditorStore();
  const newestFirst = useMemo(
    () => versions.toSorted((a, b) => b.version - a.version),
    [versions]
  );
  return (
    <Select
      value={current}
      onValueChange={async (id) => {
        if (id === current) return;
        await store.getState().flush();
        navigate(path.to.method("make", id));
      }}
    >
      <SelectTrigger size="sm" aria-label={t`Version`} className="w-auto gap-2">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {newestFirst.map(({ id, version, status }) => (
          <SelectItem key={id} value={id}>
            <span className="flex items-center gap-2">
              <Trans>Version {version}</Trans>
              <MakeMethodVersionStatus status={status as MakeMethodStatus} />
            </span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
