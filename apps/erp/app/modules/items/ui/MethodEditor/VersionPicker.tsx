// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import { ITEM_TYPE_PAGES } from "@carbon/database/access";
import { useLoaderQuery } from "@carbon/query";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  useDisclosure
} from "@carbon/react";
import { useLingui } from "@lingui/react/macro";
import { useMemo } from "react";
import { useNavigate } from "react-router";
import { usePermissions } from "~/hooks";
import type { ItemType } from "~/modules/shared/types";
import type { loader as editabilityLoader } from "~/routes/api+/methods+/make.$id.editability";
import { path } from "~/utils/path";
import type { MethodChangeSize } from "../../items.utils";
import MakeMethodVersionStatus from "../Item/MakeMethodVersionStatus";
import {
  type ChangeNoticeLockState,
  MethodVersionActions,
  type MethodVersionRow
} from "../Item/MethodVersionActions";
import { ChangeSizeBadge } from "./ChangeSizeBadge";
import { CopyFromItemDialog } from "./CopyFromItemDialog";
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
 * The version actions beside the picker: new and duplicate versions, copy
 * from another item, release, roll out and change notice. The draft is saved
 * before a dialog opens, so a copy or a release takes what the page shows.
 */
export function VersionActions(props: {
  itemId: string;
  type: ItemType;
  versions: readonly MethodVersionRow[];
  current: string;
  changeNoticeLock: ChangeNoticeLockState;
}) {
  const store = useMethodEditorStore();
  const copyDialog = useDisclosure();
  const copyLock = useCopyLock(props);
  return (
    <>
      <MethodVersionActions
        itemId={props.itemId}
        type={props.type}
        makeMethods={props.versions}
        currentMethodId={props.current}
        changeNoticeLock={props.changeNoticeLock}
        beforeAction={() => store.getState().flush()}
        copyFromItem={{
          onSelect: copyDialog.onOpen,
          disabledReason: copyLock
        }}
      />
      <CopyFromItemDialog
        open={copyDialog.isOpen}
        onClose={copyDialog.onClose}
        itemId={props.itemId}
        types={[props.type]}
      />
    </>
  );
}

/**
 * Why the version shown takes no copy, or null: a copy is an edit, so the
 * editor's lock (`getMethodEditability`) and Edit on the item's page decide.
 */
function useCopyLock({
  type,
  versions,
  current
}: {
  type: ItemType;
  versions: readonly MethodVersionRow[];
  current: string;
}): string | null {
  const { t } = useLingui();
  const permissions = usePermissions();
  const page = ITEM_TYPE_PAGES[type];
  const status = versions.find((v) => v.id === current)?.status;
  const editability = useLoaderQuery<typeof editabilityLoader>(
    status === "Draft" ? path.to.api.methodEditability(current) : null
  );
  if (!page || !permissions.has({ [page]: "Edit" }))
    return t`You can view this method but not change it.`;
  if (status !== "Draft") return t`Only a Draft takes a copy.`;
  if (editability.error)
    return t`This method's locks could not be checked. Reload to try again.`;
  if (!editability.data) return t`Checking this version's locks…`;
  return editability.data.editable
    ? null
    : (editability.data.message ?? t`This version is read only.`);
}
