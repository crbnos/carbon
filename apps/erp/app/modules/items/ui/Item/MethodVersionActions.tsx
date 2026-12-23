// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import { ITEM_TYPE_PAGES, Permissions } from "@carbon/database/access";
import { Submit, ValidatedForm } from "@carbon/form";
import { useAction } from "@carbon/query";
import {
  Alert,
  AlertTitle,
  afterDialogCloses,
  Badge,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuIcon,
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  IconButton,
  Modal,
  ModalBody,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  useDisclosure,
  VStack
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { useState } from "react";
import {
  LuCirclePlus,
  LuCopy,
  LuEllipsis,
  LuGitPullRequestArrow,
  LuImport,
  LuRocket,
  LuStar,
  LuTrash2,
  LuTriangleAlert,
  LuUndo2
} from "react-icons/lu";
import { Hidden } from "~/components/Form";
import { usePermissions } from "~/hooks";
import { makeMethodVersionValidator } from "~/modules/items/items.models";
import type { ChangeNoticeForItem } from "~/modules/items/items.service";
import {
  type MethodChangeSize,
  openMethodDraft
} from "~/modules/items/items.utils";
import {
  CreateChangeNoticeModal,
  ItemChangeNoticeLock
} from "~/modules/items/ui/ChangeNotice";
import {
  useMethodRelease,
  useMethodReleases
} from "~/modules/items/ui/MethodEditor/release-requests";
import { methodVersionName } from "~/modules/items/ui/MethodEditor/version-name";
import type { ItemType } from "~/modules/shared/types";
import { path } from "~/utils/path";
import MakeMethodVersionStatus from "./MakeMethodVersionStatus";
import { canRelease, releasesFirstVersion } from "./method-release";
import { ReleaseDialog } from "./ReleaseDialog";
import { RolloutDialog } from "./RolloutDialog";

/** One version of an item's method, and for a Draft what making it Active would release (`getMakeMethods`). */
export type MethodVersionRow = {
  id: string;
  /** Identity only (URLs, the database): screens name a version by its label. */
  version: number;
  status: Database["public"]["Enums"]["makeMethodStatus"];
  versionLabel?: string | null;
  nextRelease?: { versionLabel: string; changeSize: MethodChangeSize } | null;
  /** The change notice that owns a Draft. */
  changeOrderId?: string | null;
};

/** Open change notices that own the item: they lock its version actions. */
export type ChangeNoticeLockState = {
  changeNotices: ChangeNoticeForItem[];
  isLocked: boolean;
};

/**
 * The item's versions as its pages show them: names, pending release
 * requests, and what the user may do to each under the item's approval rule.
 */
export function useMethodVersions<T extends MethodVersionRow>({
  itemId,
  makeMethods,
  currentMethodId
}: {
  itemId: string;
  makeMethods: readonly T[];
  currentMethodId?: string;
}) {
  const current =
    makeMethods.find((m) => m.id === currentMethodId) ?? makeMethods[0];

  // Under an approval rule, only its approvers make a version Active; anyone
  // else with Edit requests the release of a Draft. The rule is the item's,
  // so one Draft's read answers for all.
  const releaseDraft =
    current?.status === "Draft"
      ? current
      : makeMethods.find((m) => m.status === "Draft");
  // With no Draft, the version shown answers who may restore an Archived one.
  const release = useMethodRelease(releaseDraft?.id ?? current?.id ?? null);
  // A version list read straight from the table has no `nextRelease`: the
  // Draft's release read names the label it takes.
  const nameOf = (method: MethodVersionRow) =>
    methodVersionName(
      method.status === "Draft" &&
        method.nextRelease === undefined &&
        method.id === releaseDraft?.id &&
        release.data
        ? {
            ...method,
            nextRelease: { versionLabel: release.data.versionLabel }
          }
        : method
    );
  const notApprover =
    release.data?.approval.required === true &&
    !release.data.approval.canApprove;
  // Drafts waiting on an approver: one release request each.
  const releases = useMethodReleases(itemId);
  const releasePending = new Set(
    (releases.data ?? [])
      .filter((r) => r.status === "Pending")
      .map((r) => r.makeMethodId)
  );
  /** A non-approver requests a Draft's release; an Archived version only an approver restores. */
  const activeAction = (method: MethodVersionRow) =>
    // Until the rule is read, offer neither: the server refuses a non-approver.
    !release.data
      ? null
      : !notApprover
        ? ("activate" as const)
        : method.status === "Draft" && !releasePending.has(method.id)
          ? ("request" as const)
          : null;

  // New Version releases an item's only Draft first: under a rule, only an
  // approver may (`createMakeMethodVersion` refuses anyone else).
  const releasesOnlyDraft =
    makeMethods.length === 1 && makeMethods[0]?.status === "Draft";
  const newVersionBlocked = releasesOnlyDraft && (!release.data || notApprover);

  return {
    current,
    nameOf,
    notApprover,
    releasePending,
    activeAction,
    newVersionBlocked,
    newestFirst: makeMethods.toSorted((a, b) => b.version - a.version)
  };
}

/**
 * The version actions of an item's method, on the version shown: new and
 * duplicate versions, its release (Make Active, or a request under an approval
 * rule), rolling it out to open jobs, and a new change notice. A ⋯ menu with
 * its dialogs. The method editor adds Copy from another item.
 */
export function MethodVersionActions({
  itemId,
  type,
  makeMethods,
  currentMethodId,
  changeNoticeLock,
  beforeAction,
  copyFromItem,
  releaseBlockedReason = null
}: {
  itemId: string;
  type: ItemType;
  makeMethods: readonly MethodVersionRow[];
  currentMethodId: string;
  changeNoticeLock: ChangeNoticeLockState;
  /** Runs before a dialog opens: the editor saves its draft, so a copy or a release takes it. */
  beforeAction?: () => Promise<void>;
  /** The editor's Copy from another item: what opens it, and why it is off (null: on). */
  copyFromItem?: { onSelect: () => void; disabledReason: string | null };
  /** Why the version shown may not be released yet (an empty method), or null. */
  releaseBlockedReason?: string | null;
}) {
  const { t } = useLingui();
  const permissions = usePermissions();
  const {
    current,
    nameOf,
    notApprover,
    releasePending,
    activeAction,
    newVersionBlocked,
    newestFirst
  } = useMethodVersions({ itemId, makeMethods, currentMethodId });

  const newVersionModal = useDisclosure();
  const changeNoticeModal = useDisclosure();
  const activeMethodModal = useDisclosure();
  const rolloutModal = useDisclosure();
  const discardModal = useDisclosure();
  // The version New Version copies: the one shown, or one chosen to duplicate.
  const [copyFrom, setCopyFrom] = useState<MethodVersionRow | null>(null);
  // What the New Version dialog makes: a draft, or a draft of an old version.
  const [purpose, setPurpose] = useState<NewVersionPurpose>("draft");

  if (!current) return null;

  const { changeNotices, isLocked } = changeNoticeLock;
  const { canCreate, canEdit, canCreateChangeNotice } = versionPermissions(
    type,
    permissions
  );
  const action = activeAction(current);
  const { activatesSource, oneDraft } = draftRules(makeMethods);
  const versionBlocked =
    !canCreate || isLocked || newVersionBlocked || oneDraft;

  const openWith = async (open: () => void) => {
    await beforeAction?.();
    open();
  };
  const openNewVersion = (
    from: MethodVersionRow,
    as: NewVersionPurpose = "draft"
  ) =>
    openWith(() => {
      setCopyFrom(from);
      setPurpose(as);
      newVersionModal.onOpen();
    });
  const source = copyFrom ?? current;
  const maxVersion = Math.max(...makeMethods.map((m) => m.version));

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <IconButton
            variant="secondary"
            aria-label={t`Version actions`}
            icon={<LuEllipsis />}
          />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="min-w-[240px]">
          <NewVersionMenuItems
            current={current}
            newestFirst={newestFirst}
            nameOf={nameOf}
            changeNoticeLock={changeNoticeLock}
            isBlocked={versionBlocked}
            oneDraft={oneDraft}
            onNewVersion={openNewVersion}
          />
          {copyFromItem && <CopyFromItemMenuItem copyFromItem={copyFromItem} />}
          <DropdownMenuSeparator />
          <ItemChangeNoticeLock
            changeNotices={changeNotices}
            isLocked={isLocked}
            reason={<ActiveVersionLockReason changeNotices={changeNotices} />}
          >
            <ReleaseMenuItem
              isDisabled={
                !canRelease(current, action, isLocked, canEdit) ||
                releaseBlockedReason !== null
              }
              isRequest={action === "request"}
              blockedReason={releaseBlockedReason}
              notApprover={notApprover}
              isDraft={current.status === "Draft"}
              isPending={releasePending.has(current.id)}
              onSelect={() => openWith(activeMethodModal.onOpen)}
            />
          </ItemChangeNoticeLock>
          {current.status === "Active" && (
            <DropdownMenuItem
              disabled={!permissions.has(Permissions.Production.Jobs.View)}
              onClick={rolloutModal.onOpen}
            >
              <DropdownMenuIcon icon={<LuRocket />} />
              <Trans>Roll Out to Jobs</Trans>
            </DropdownMenuItem>
          )}
          {canCreateChangeNotice && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={changeNoticeModal.onOpen}>
                <DropdownMenuIcon icon={<LuGitPullRequestArrow />} />
                <Trans>New Change Notice</Trans>
              </DropdownMenuItem>
            </>
          )}
          {current.status === "Draft" && makeMethods.length > 1 && (
            <DiscardDraftMenuItem
              changeNotices={changeNotices}
              ownedByNotice={Boolean(current.changeOrderId)}
              canEdit={canEdit}
              onSelect={discardModal.onOpen}
            />
          )}
        </DropdownMenuContent>
      </DropdownMenu>

      <NewVersionModal
        open={newVersionModal.isOpen}
        onClose={() => {
          newVersionModal.onClose();
          // After it has closed: its text names the version copied.
          afterDialogCloses(() => setCopyFrom(null));
        }}
        currentMethodId={current.id}
        copyFromId={source.id}
        copyFromName={nameOf(source)}
        // The item's only version becomes Active when the new Draft is made.
        activatesSource={activatesSource}
        nextVersion={maxVersion + 1}
        purpose={purpose}
      />

      <DiscardVersionDialog
        open={discardModal.isOpen}
        makeMethodId={current.id}
        onClose={discardModal.onClose}
      />

      <ReleaseDialog
        open={activeMethodModal.isOpen}
        mode={action === "request" ? "request" : "activate"}
        makeMethodId={current.id}
        methodToReplace={current.id}
        name={nameOf(current)}
        nextRelease={current.nextRelease}
        firstVersion={releasesFirstVersion(makeMethods)}
        onClose={activeMethodModal.onClose}
      />

      <RolloutDialog
        key={current.id}
        open={rolloutModal.isOpen}
        makeMethodId={current.id}
        versionLabel={current.versionLabel ?? null}
        canUpgrade={permissions.has(Permissions.Production.Jobs.Edit)}
        onClose={rolloutModal.onClose}
      />

      <CreateChangeNoticeModal
        itemId={itemId}
        open={changeNoticeModal.isOpen}
        onClose={changeNoticeModal.onClose}
      />
    </>
  );
}

/** What New Version makes: the item's draft, or a draft of an old version. */
type NewVersionPurpose = "draft" | "revert";

/** What the user may do to this type of item's versions. */
function versionPermissions(
  type: ItemType,
  permissions: ReturnType<typeof usePermissions>
) {
  const page = ITEM_TYPE_PAGES[type];
  return {
    canCreate: !!page && permissions.has({ [page]: "Create" }),
    canEdit: !!page && permissions.has({ [page]: "Edit" }),
    canCreateChangeNotice:
      (type === "Part" || type === "Tool") &&
      permissions.has(Permissions.Parts.ChangeNotices.Create)
  };
}

/** What the item's versions allow of a new Draft. */
function draftRules(makeMethods: readonly MethodVersionRow[]) {
  // The item's only version is released as its successor is drafted, unless
  // it is Active already: then there is nothing to release or warn about.
  const activatesSource =
    makeMethods.length === 1 && makeMethods[0]?.status !== "Active";
  // An item has one draft at a time.
  const openDraft = openMethodDraft(
    makeMethods.map((m) => ({
      id: m.id,
      status: m.status,
      changeOrderId: m.changeOrderId ?? null
    }))
  );
  return {
    activatesSource,
    oneDraft: openDraft !== undefined && !activatesSource
  };
}

/** New Version, Revert on an Archived version, and Duplicate once there are two. */
function NewVersionMenuItems({
  current,
  newestFirst,
  nameOf,
  changeNoticeLock: { changeNotices, isLocked },
  isBlocked,
  oneDraft,
  onNewVersion
}: {
  current: MethodVersionRow;
  newestFirst: readonly MethodVersionRow[];
  nameOf: (method: MethodVersionRow) => string | null;
  changeNoticeLock: ChangeNoticeLockState;
  isBlocked: boolean;
  oneDraft: boolean;
  onNewVersion: (from: MethodVersionRow, as?: NewVersionPurpose) => void;
}) {
  const { t } = useLingui();
  const oneDraftReason = oneDraft
    ? t`Release or discard the draft first: an item has one draft at a time`
    : null;
  return (
    <>
      <ItemChangeNoticeLock changeNotices={changeNotices} isLocked={isLocked}>
        <DropdownMenuItem
          disabled={isBlocked}
          onClick={() => onNewVersion(current)}
        >
          <DropdownMenuIcon icon={<LuCirclePlus />} />
          <span className="flex flex-col">
            <Trans>New Version</Trans>
            <MenuNote>{oneDraftReason}</MenuNote>
          </span>
        </DropdownMenuItem>
      </ItemChangeNoticeLock>
      {current.status === "Archived" && (
        <DropdownMenuItem
          disabled={isBlocked}
          onClick={() => onNewVersion(current, "revert")}
        >
          <DropdownMenuIcon icon={<LuUndo2 />} />
          <Trans>Revert to this version</Trans>
        </DropdownMenuItem>
      )}
      {newestFirst.length > 1 && (
        <ItemChangeNoticeLock changeNotices={changeNotices} isLocked={isLocked}>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger disabled={isBlocked}>
              <DropdownMenuIcon icon={<LuCopy />} />
              <Trans>Duplicate Version</Trans>
            </DropdownMenuSubTrigger>
            <DropdownMenuPortal>
              <DropdownMenuSubContent>
                {newestFirst.map((method) => (
                  <DropdownMenuItem
                    key={method.id}
                    onClick={() => onNewVersion(method)}
                  >
                    <span className="flex items-center gap-2">
                      <VersionName name={nameOf(method)} />
                      <MakeMethodVersionStatus status={method.status} />
                    </span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuSubContent>
            </DropdownMenuPortal>
          </DropdownMenuSub>
        </ItemChangeNoticeLock>
      )}
    </>
  );
}

function CopyFromItemMenuItem({
  copyFromItem
}: {
  copyFromItem: { onSelect: () => void; disabledReason: string | null };
}) {
  return (
    <DropdownMenuItem
      disabled={copyFromItem.disabledReason !== null}
      onClick={copyFromItem.onSelect}
    >
      <DropdownMenuIcon icon={<LuImport />} />
      <span className="flex flex-col">
        <Trans>Copy from another item…</Trans>
        {copyFromItem.disabledReason && (
          <span className="text-xs text-muted-foreground">
            {copyFromItem.disabledReason}
          </span>
        )}
      </span>
    </DropdownMenuItem>
  );
}

/** Set as Active, or Request Release under an approval rule. */
function ReleaseMenuItem({
  isDisabled,
  isRequest,
  blockedReason,
  notApprover,
  isDraft,
  isPending,
  onSelect
}: {
  isDisabled: boolean;
  isRequest: boolean;
  blockedReason: string | null;
  notApprover: boolean;
  isDraft: boolean;
  isPending: boolean;
  onSelect: () => void;
}) {
  return (
    <DropdownMenuItem disabled={isDisabled} onClick={onSelect}>
      <DropdownMenuIcon icon={<LuStar />} />
      <span className="flex flex-col">
        {isRequest ? (
          <Trans>Request Release</Trans>
        ) : (
          <Trans>Set as Active Version</Trans>
        )}
        {blockedReason ? (
          <MenuNote>{blockedReason}</MenuNote>
        ) : (
          <ActiveVersionNote
            notApprover={notApprover}
            isDraft={isDraft}
            isPending={isPending}
          />
        )}
      </span>
    </DropdownMenuItem>
  );
}

function DiscardDraftMenuItem({
  changeNotices,
  ownedByNotice,
  canEdit,
  onSelect
}: {
  changeNotices: ChangeNoticeLockState["changeNotices"];
  ownedByNotice: boolean;
  canEdit: boolean;
  onSelect: () => void;
}) {
  return (
    <>
      <DropdownMenuSeparator />
      {/* A notice's draft is the notice's to discard: its lock says so. */}
      <ItemChangeNoticeLock
        changeNotices={changeNotices}
        isLocked={ownedByNotice}
      >
        <DropdownMenuItem
          destructive
          disabled={!canEdit || ownedByNotice}
          onClick={onSelect}
        >
          <DropdownMenuIcon icon={<LuTrash2 />} />
          <Trans>Discard draft</Trans>
        </DropdownMenuItem>
      </ItemChangeNoticeLock>
    </>
  );
}

/** Why a menu item is off, under its name. */
function MenuNote({ children }: { children: string | null }) {
  if (!children) return null;
  return <span className="text-xs text-muted-foreground">{children}</span>;
}

/** Deleting a Draft cannot be undone: it asks first. */
function DiscardVersionDialog({
  open,
  makeMethodId,
  onClose
}: {
  open: boolean;
  makeMethodId: string;
  onClose: () => void;
}) {
  // A refusal is toasted; success opens the version that stands in its place.
  const discard = useAction({ onSettled: onClose });
  return (
    <Modal open={open} onOpenChange={(next) => !next && onClose()}>
      <ModalContent>
        <ModalHeader>
          <ModalTitle>
            <Trans>Discard this draft</Trans>
          </ModalTitle>
          <ModalDescription>
            <Trans>
              It is deleted with every change saved on it. Released versions and
              jobs already made are not affected. This cannot be undone.
            </Trans>
          </ModalDescription>
        </ModalHeader>
        <ModalFooter>
          <Button onClick={onClose} variant="secondary">
            <Trans>Cancel</Trans>
          </Button>
          <Button
            variant="destructive"
            isLoading={discard.isPending}
            isDisabled={discard.isPending}
            onClick={() =>
              void discard.submit(null, {
                method: "post",
                action: path.to.discardMethodVersion(makeMethodId)
              })
            }
          >
            <Trans>Discard</Trans>
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

function NewVersionModal({
  open,
  onClose,
  currentMethodId,
  copyFromId,
  copyFromName,
  activatesSource,
  nextVersion,
  purpose
}: {
  open: boolean;
  onClose: () => void;
  /** The version shown: the new one replaces it in the URL. */
  currentMethodId: string;
  copyFromId: string;
  copyFromName: string | null;
  activatesSource: boolean;
  nextVersion: number;
  purpose: NewVersionPurpose;
}) {
  // A refusal is toasted; success redirects to the new Draft.
  const fetcher = useAction();
  return (
    <Modal open={open} onOpenChange={(next) => !next && onClose()}>
      <ModalContent>
        <ValidatedForm
          method="post"
          fetcher={fetcher}
          action={`${path.to.newMakeMethodVersion}?methodToReplace=${currentMethodId}`}
          validator={makeMethodVersionValidator}
          defaultValues={{
            copyFromId,
            activeVersionId: activatesSource ? copyFromId : undefined,
            version: nextVersion
          }}
          onSubmit={onClose}
        >
          <ModalHeader>
            <ModalTitle>
              {purpose === "revert" ? (
                <Trans>Revert to this version</Trans>
              ) : (
                <Trans>New Version</Trans>
              )}
            </ModalTitle>
            <ModalDescription>
              {purpose === "revert" ? (
                <Trans>
                  This starts a draft with the content of this version. Nothing
                  changes for jobs until you release that draft, which takes the
                  next version label.
                </Trans>
              ) : (
                <Trans>Create a new version of the manufacturing method</Trans>
              )}
            </ModalDescription>
          </ModalHeader>
          <ModalBody>
            <Hidden name="copyFromId" value={copyFromId} />
            <Hidden
              name="activeVersionId"
              value={activatesSource ? copyFromId : undefined}
            />
            {/* Identity only: the new Draft is named by the label it takes when made Active. */}
            <Hidden name="version" value={nextVersion} />
            <VStack spacing={4}>
              <p className="text-sm text-muted-foreground">
                {copyFromName ? (
                  <Trans>
                    The new version is a Draft copy of {copyFromName}.
                  </Trans>
                ) : (
                  <Trans>
                    The new version is a Draft copy of this version.
                  </Trans>
                )}
              </p>
              {activatesSource && (
                <Alert variant="warning">
                  <LuTriangleAlert className="h-4 w-4" />
                  <AlertTitle>
                    <Trans>
                      This will set the current version of the make method to{" "}
                      <MakeMethodVersionStatus status="Active" /> making it
                      read-only.
                    </Trans>
                  </AlertTitle>
                </Alert>
              )}
            </VStack>
          </ModalBody>
          <ModalFooter>
            <Button onClick={onClose} variant="secondary">
              <Trans>Cancel</Trans>
            </Button>
            <Submit>
              {purpose === "revert" ? (
                <Trans>Start draft</Trans>
              ) : (
                <Trans>Create Version</Trans>
              )}
            </Submit>
          </ModalFooter>
        </ValidatedForm>
      </ModalContent>
    </Modal>
  );
}

/**
 * A version's name (`v1.1.0`); a Draft of another item, whose next label is
 * not read, has none and shows its status alone.
 */
export function VersionName({ name }: { name: string | null }) {
  if (!name) return null;
  return <Badge variant="outline">{name}</Badge>;
}

// Why Make Active is not offered, under the menu item's label.
function ActiveVersionNote({
  notApprover,
  isDraft,
  isPending
}: {
  notApprover: boolean;
  isDraft: boolean;
  isPending: boolean;
}) {
  if (!notApprover) return null;
  return (
    <span className="text-xs text-muted-foreground">
      {!isDraft ? (
        <Trans>Only an approver of this item can make it active.</Trans>
      ) : isPending ? (
        <Trans>An approver of this item decides the release.</Trans>
      ) : (
        <Trans>An approver of this item decides.</Trans>
      )}
    </span>
  );
}

/**
 * Why the active version can't change: the lock's default wording is about
 * creating new versions, which is not what Make Active does.
 */
export function ActiveVersionLockReason({
  changeNotices
}: {
  changeNotices: ChangeNoticeForItem[];
}) {
  const ids = changeNotices.map((co) => co.changeOrderId).join(", ");
  if (changeNotices.length === 0) {
    return (
      <Trans>
        Change notices could not be loaded, so the active version cannot be
        changed. Reload to try again.
      </Trans>
    );
  }
  if (changeNotices.length === 1) {
    return (
      <Trans>
        Open in change notice {ids}. Release it to change the active version.
      </Trans>
    );
  }
  return (
    <Trans>
      Open in change notices {ids}. Release them to change the active version.
    </Trans>
  );
}
