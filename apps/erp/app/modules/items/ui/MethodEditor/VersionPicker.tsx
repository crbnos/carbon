// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import { ITEM_TYPE_PAGES } from "@carbon/database/access";
import { useLoaderQuery } from "@carbon/query";
import {
  Button,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  useDisclosure
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { type ReactElement, useMemo } from "react";
import { useNavigate } from "react-router";
import { usePermissions } from "~/hooks";
import type { MethodChangeSize } from "~/modules/items/items.utils";
import { ItemChangeNoticeLock } from "~/modules/items/ui/ChangeNotice";
import MakeMethodVersionStatus from "~/modules/items/ui/Item/MakeMethodVersionStatus";
import {
  canRelease,
  releasesFirstVersion
} from "~/modules/items/ui/Item/method-release";
import {
  ActiveVersionLockReason,
  type ChangeNoticeLockState,
  MethodVersionActions,
  type MethodVersionRow,
  useMethodVersions
} from "~/modules/items/ui/Item/MethodVersionActions";
import { ReleaseDialog } from "~/modules/items/ui/Item/ReleaseDialog";
import type { ItemType } from "~/modules/shared/types";
import type { loader as editabilityLoader } from "~/routes/api+/methods+/make.$id.editability";
import { path } from "~/utils/path";
import { ChangeSizeBadge } from "./ChangeSizeBadge";
import { CopyFromItemDialog } from "./CopyFromItemDialog";
import { useMethodEditor, useMethodEditorStore } from "./state/hooks";
import { EMPTY_KEYS, groupKey } from "./state/model";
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
  const shown = versions.find((v) => v.id === current);
  const firstVersion = releasesFirstVersion(versions);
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
        {/* Its own label: Radix fills an empty value only once the items
            mount on the client, so the server would render it blank. */}
        <SelectValue>
          {shown && (
            <VersionLabel
              version={shown}
              firstVersion={firstVersion}
              sizeClassName="hidden @min-[60rem]:inline-flex"
            />
          )}
        </SelectValue>
      </SelectTrigger>
      <SelectContent>
        {newestFirst.map((v) => (
          <SelectItem key={v.id} value={v.id}>
            <VersionLabel version={v} firstVersion={firstVersion} />
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** A version as the picker names it: its label, status and change size. */
function VersionLabel({
  version,
  firstVersion,
  sizeClassName
}: {
  version: MethodVersion;
  /** No version is Active: a Draft's release would be the first. */
  firstVersion: boolean;
  /** The header's trigger hides the size in a narrow pane; the list keeps it. */
  sizeClassName?: string;
}) {
  return (
    <span className="flex items-center gap-2">
      {methodVersionName(version)}
      <MakeMethodVersionStatus status={version.status as MakeMethodStatus} />
      {version.nextRelease && (
        <ChangeSizeBadge
          size={version.nextRelease.changeSize}
          firstVersion={firstVersion}
          className={sizeClassName}
        />
      )}
    </span>
  );
}

/**
 * Why the method shown may not be released yet, or null: one with no
 * operation and no part would give new jobs nothing to make.
 */
function useEmptyMethodReason(): string | null {
  const { t } = useLingui();
  // Runs on each change of the store, so it sees the model's in-place edits.
  const empty = useMethodEditor((s) => {
    const top = (entity: "operation" | "material") =>
      (s.model.children.get(groupKey(null, entity)) ?? EMPTY_KEYS).length;
    return top("operation") === 0 && top("material") === 0;
  });
  return empty ? t`Add an operation or part first` : null;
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
  const emptyReason = useEmptyMethodReason();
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
        releaseBlockedReason={emptyReason}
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

/**
 * On a Draft: which version new jobs use until this one is Active, with the
 * way to make it so (Set as Active, or Request Release under an approval
 * rule) as the version menu offers it. A Draft a change notice owns is
 * released with the notice, so it only says so.
 */
export function NewJobsNotice({
  itemId,
  type,
  versions,
  current,
  changeNoticeLock,
  ownedByChangeNotice
}: {
  itemId: string;
  type: ItemType;
  versions: readonly MethodVersionRow[];
  current: string;
  changeNoticeLock: ChangeNoticeLockState;
  ownedByChangeNotice: boolean;
}) {
  const permissions = usePermissions();
  const store = useMethodEditorStore();
  const dialog = useDisclosure();
  const emptyReason = useEmptyMethodReason();
  const {
    current: draft,
    nameOf,
    activeAction
  } = useMethodVersions({
    itemId,
    makeMethods: versions,
    currentMethodId: current
  });
  if (!draft || draft.status !== "Draft") return null;
  const active = versions.find((v) => v.status === "Active");
  const activeName = active ? methodVersionName(active) : null;
  const page = ITEM_TYPE_PAGES[type];
  const canEdit = !!page && permissions.has({ [page]: "Edit" });
  const action = activeAction(draft);
  const { changeNotices, isLocked } = changeNoticeLock;

  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <span>
        {activeName ? (
          ownedByChangeNotice ? (
            <Trans>
              New jobs use {activeName} until the change notice is released.
            </Trans>
          ) : (
            <Trans>New jobs use {activeName} until this Draft is Active.</Trans>
          )
        ) : ownedByChangeNotice ? (
          <Trans>
            No version is Active. New jobs can use this method once the change
            notice is released.
          </Trans>
        ) : (
          <Trans>
            No version is Active. New jobs can use this method once this Draft
            is Active.
          </Trans>
        )}
      </span>
      {!ownedByChangeNotice && (
        <>
          <ItemChangeNoticeLock
            changeNotices={changeNotices}
            isLocked={isLocked}
            className="w-fit"
            reason={<ActiveVersionLockReason changeNotices={changeNotices} />}
          >
            <ReleaseBlockedTooltip reason={emptyReason}>
              <Button
                size="sm"
                variant="secondary"
                isDisabled={
                  !canRelease(draft, action, isLocked, canEdit) ||
                  emptyReason !== null
                }
                onClick={async () => {
                  // The release takes what the page shows.
                  await store.getState().flush();
                  dialog.onOpen();
                }}
              >
                {action === "request" ? (
                  <Trans>Request Release</Trans>
                ) : (
                  <Trans>Set as Active</Trans>
                )}
              </Button>
            </ReleaseBlockedTooltip>
          </ItemChangeNoticeLock>
          <ReleaseDialog
            open={dialog.isOpen}
            mode={action === "request" ? "request" : "activate"}
            makeMethodId={draft.id}
            methodToReplace={draft.id}
            name={nameOf(draft)}
            nextRelease={draft.nextRelease}
            firstVersion={releasesFirstVersion(versions)}
            onClose={dialog.onClose}
          />
        </>
      )}
    </span>
  );
}

/** A disabled button takes no hover: the tooltip sits on a span around it. */
function ReleaseBlockedTooltip({
  reason,
  children
}: {
  reason: string | null;
  children: ReactElement;
}) {
  if (!reason) return children;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span tabIndex={0} className="w-fit">
          {children}
        </span>
      </TooltipTrigger>
      <TooltipContent>{reason}</TooltipContent>
    </Tooltip>
  );
}
