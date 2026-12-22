// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import { ITEM_TYPE_PAGES } from "@carbon/database/access";
import { useLoaderQuery } from "@carbon/query";
import {
  Badge,
  Button,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  useDisclosure
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMemo } from "react";
import { useNavigate } from "react-router";
import { usePermissions } from "~/hooks";
import type { MethodChangeSize } from "~/modules/items/items.utils";
import { ItemChangeNoticeLock } from "~/modules/items/ui/ChangeNotice";
import MakeMethodVersionStatus from "~/modules/items/ui/Item/MakeMethodVersionStatus";
import {
  ActiveVersionLockReason,
  canRelease,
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
import { useChangeCounts, useMethodEditorStore } from "./state/hooks";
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
  /** Set for a trial: a named variant beside the item's draft. */
  trialName?: string | null;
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
        <SelectValue>{shown && <VersionLabel version={shown} />}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        {newestFirst.map((v) => (
          <SelectItem key={v.id} value={v.id}>
            <VersionLabel version={v} />
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** A version as the picker names it: its label, status and change size. */
function VersionLabel({ version }: { version: MethodVersion }) {
  return (
    <span className="flex items-center gap-2">
      {methodVersionName(version)}
      {version.trialName ? (
        <Badge variant="yellow">
          <Trans>Trial</Trans>
        </Badge>
      ) : (
        <MakeMethodVersionStatus status={version.status as MakeMethodStatus} />
      )}
      {!version.trialName && version.nextRelease && (
        <ChangeSizeBadge size={version.nextRelease.changeSize} />
      )}
    </span>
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
  const counts = useChangeCounts();
  const unsaved =
    counts.created + counts.edited + counts.moved + counts.deleted > 0;
  return (
    <>
      <MethodVersionActions
        itemId={props.itemId}
        type={props.type}
        makeMethods={props.versions}
        currentMethodId={props.current}
        changeNoticeLock={props.changeNoticeLock}
        beforeAction={() => store.getState().flush()}
        unsaved={unsaved}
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

  // A trial is never the method new jobs use: it is promoted first.
  if (draft.trialName) {
    return (
      <span>
        {activeName ? (
          <Trans>
            Only jobs made from this trial use it. New jobs use {activeName}.
            Promote the trial to the draft to release it.
          </Trans>
        ) : (
          <Trans>
            Only jobs made from this trial use it. Promote the trial to the
            draft to release it.
          </Trans>
        )}
      </span>
    );
  }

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
            <Button
              size="sm"
              variant="secondary"
              isDisabled={!canRelease(draft, action, isLocked, canEdit)}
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
          </ItemChangeNoticeLock>
          <ReleaseDialog
            open={dialog.isOpen}
            mode={action === "request" ? "request" : "activate"}
            makeMethodId={draft.id}
            methodToReplace={draft.id}
            name={nameOf(draft)}
            nextRelease={draft.nextRelease}
            onClose={dialog.onClose}
          />
        </>
      )}
    </span>
  );
}
