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
import { useLingui } from "@lingui/react/macro";
import { useMemo } from "react";
import { useNavigate } from "react-router";
import type { ItemType } from "~/modules/shared/types";
import { path } from "~/utils/path";
import type { MethodChangeSize } from "../../items.utils";
import MakeMethodVersionStatus from "../Item/MakeMethodVersionStatus";
import {
  type ChangeNoticeLockState,
  MethodVersionActions,
  type MethodVersionRow
} from "../Item/MethodVersionActions";
import { ChangeSizeBadge } from "./ChangeSizeBadge";
import { useMethodEditorStore } from "./state/hooks";
import { methodVersionName } from "./version-name";

type MakeMethodStatus = Database["public"]["Enums"]["makeMethodStatus"];

/** One version of the item's method, as the route reads them. */
export type MethodVersion = {
  id: string;
  /** Identity only (URLs, the database): screens name a version by its label. */
  version: number;
  status: string;
  /** Its release label (`1.2.0`); null until it is first made Active. */
  versionLabel?: string | null;
  /** A Draft's label and change size if it were made Active now. */
  nextRelease?: { versionLabel: string; changeSize: MethodChangeSize } | null;
};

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
        {newestFirst.map((v) => (
          <SelectItem key={v.id} value={v.id}>
            <span className="flex items-center gap-2">
              {methodVersionName(v)}
              <MakeMethodVersionStatus status={v.status as MakeMethodStatus} />
              {v.nextRelease && (
                <ChangeSizeBadge size={v.nextRelease.changeSize} />
              )}
            </span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/**
 * The version actions beside the picker: new and duplicate versions, release,
 * roll out and change notice. The draft is saved before a dialog opens, so a
 * copy or a release takes what the page shows.
 */
export function VersionActions(props: {
  itemId: string;
  type: ItemType;
  versions: readonly MethodVersionRow[];
  current: string;
  changeNoticeLock: ChangeNoticeLockState;
}) {
  const store = useMethodEditorStore();
  return (
    <MethodVersionActions
      itemId={props.itemId}
      type={props.type}
      makeMethods={props.versions}
      currentMethodId={props.current}
      changeNoticeLock={props.changeNoticeLock}
      beforeAction={() => store.getState().flush()}
    />
  );
}
