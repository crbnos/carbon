// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import { ITEM_TYPE_PAGES, Permissions } from "@carbon/database/access";
import { makeMethodStatus } from "@carbon/database/lifecycle";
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
  LuFlaskConical,
  LuStar,
  LuTrash2,
  LuTriangleAlert,
  LuUndo2
} from "react-icons/lu";
import { Link } from "react-router";
import { Hidden, Input } from "~/components/Form";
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
  /** Set for a trial: a named variant beside the item's draft. */
  trialName?: string | null;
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
      : makeMethods.find((m) => m.status === "Draft" && !m.trialName);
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
 * Whether the version may be made Active, or its release requested, by this
 * user: the menu's Set as Active and the editor's notice ask the same.
 */
export function canRelease(
  version: MethodVersionRow,
  action: "activate" | "request" | null,
  changeNoticeLocked: boolean,
  canEdit: boolean
): boolean {
  return (
    makeMethodStatus.next(version.status).includes("Active") &&
    !changeNoticeLocked &&
    action !== null &&
    canEdit
  );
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
  unsaved = false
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
  /** The editor has changes it has not saved: a trial job would not have them. */
  unsaved?: boolean;
}) {
  const { t } = useLingui();
  const permissions = usePermissions();
  const page = ITEM_TYPE_PAGES[type];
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
  // What the New Version dialog makes: a draft, a draft of an old version, or a trial.
  const [purpose, setPurpose] = useState<NewVersionPurpose>("draft");
  const promote = useAction();

  if (!current) return null;

  const { changeNotices, isLocked } = changeNoticeLock;
  const canCreate = !!page && permissions.has({ [page]: "Create" });
  const canEdit = !!page && permissions.has({ [page]: "Edit" });
  const canCreateChangeNotice =
    (type === "Part" || type === "Tool") &&
    permissions.has(Permissions.Parts.ChangeNotices.Create);
  const action = activeAction(current);
  // The item's only version is released as its successor is drafted.
  const activatesSource = makeMethods.length === 1;
  // An item has one draft at a time; a trial is beside it.
  const openDraft = openMethodDraft(
    makeMethods.map((m) => ({
      id: m.id,
      status: m.status,
      trialName: m.trialName ?? null,
      changeOrderId: m.changeOrderId ?? null
    }))
  );
  const oneDraft = openDraft !== undefined && !activatesSource;
  const versionBlocked =
    !canCreate || isLocked || newVersionBlocked || oneDraft;
  const oneDraftReason = oneDraft
    ? t`Release or discard the draft first: an item has one draft at a time`
    : null;
  const isTrial = current.status === "Draft" && Boolean(current.trialName);
  const hasActive = makeMethods.some((m) => m.status === "Active");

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
          <ItemChangeNoticeLock
            changeNotices={changeNotices}
            isLocked={isLocked}
          >
            <DropdownMenuItem
              disabled={versionBlocked}
              onClick={() => openNewVersion(current)}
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
              disabled={versionBlocked}
              onClick={() => openNewVersion(current, "revert")}
            >
              <DropdownMenuIcon icon={<LuUndo2 />} />
              <Trans>Revert to this version</Trans>
            </DropdownMenuItem>
          )}
          {current.status === "Active" && (
            <DropdownMenuItem
              disabled={!canCreate || isLocked}
              onClick={() => openNewVersion(current, "trial")}
            >
              <DropdownMenuIcon icon={<LuFlaskConical />} />
              <Trans>New trial</Trans>
            </DropdownMenuItem>
          )}
          {newestFirst.length > 1 && (
            <ItemChangeNoticeLock
              changeNotices={changeNotices}
              isLocked={isLocked}
            >
              <DropdownMenuSub>
                <DropdownMenuSubTrigger disabled={versionBlocked}>
                  <DropdownMenuIcon icon={<LuCopy />} />
                  <Trans>Duplicate Version</Trans>
                </DropdownMenuSubTrigger>
                <DropdownMenuPortal>
                  <DropdownMenuSubContent>
                    {newestFirst.map((method) => (
                      <DropdownMenuItem
                        key={method.id}
                        onClick={() => openNewVersion(method)}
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
          {copyFromItem && (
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
          )}
          <DropdownMenuSeparator />
          {isTrial && (
            <DropdownMenuItem
              disabled={
                !canEdit ||
                unsaved ||
                openDraft !== undefined ||
                promote.isPending
              }
              onClick={() =>
                void promote.submit(null, {
                  method: "post",
                  action: path.to.promoteMethodTrial(current.id)
                })
              }
            >
              <DropdownMenuIcon icon={<LuStar />} />
              <span className="flex flex-col">
                <Trans>Promote to draft</Trans>
                <MenuNote>
                  {unsaved
                    ? t`Save or discard your changes first`
                    : openDraft
                      ? t`Release or discard the draft first: an item has one draft at a time`
                      : null}
                </MenuNote>
              </span>
            </DropdownMenuItem>
          )}
          {current.status === "Draft" && hasActive && (
            <DropdownMenuItem
              asChild={!unsaved}
              disabled={
                unsaved || !permissions.has(Permissions.Production.Jobs.Create)
              }
            >
              {unsaved ? (
                <>
                  <DropdownMenuIcon icon={<LuFlaskConical />} />
                  <span className="flex flex-col">
                    <Trans>Make trial job</Trans>
                    <MenuNote>{t`Save or discard your changes first`}</MenuNote>
                  </span>
                </>
              ) : (
                <Link
                  to={`${path.to.newJob}?itemId=${itemId}&methodVersionId=${current.id}`}
                >
                  <DropdownMenuIcon icon={<LuFlaskConical />} />
                  <Trans>Make trial job</Trans>
                </Link>
              )}
            </DropdownMenuItem>
          )}
          {/* A trial is released only as the draft it is promoted to. */}
          {!isTrial && (
            <ItemChangeNoticeLock
              changeNotices={changeNotices}
              isLocked={isLocked}
              reason={<ActiveVersionLockReason changeNotices={changeNotices} />}
            >
              <DropdownMenuItem
                disabled={!canRelease(current, action, isLocked, canEdit)}
                onClick={() => openWith(activeMethodModal.onOpen)}
              >
                <DropdownMenuIcon icon={<LuStar />} />
                <span className="flex flex-col">
                  {action === "request" ? (
                    <Trans>Request Release</Trans>
                  ) : (
                    <Trans>Set as Active Version</Trans>
                  )}
                  <ActiveVersionNote
                    notApprover={notApprover}
                    isDraft={current.status === "Draft"}
                    isPending={releasePending.has(current.id)}
                  />
                </span>
              </DropdownMenuItem>
            </ItemChangeNoticeLock>
          )}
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
            <>
              <DropdownMenuSeparator />
              {/* A notice's draft is the notice's to discard: its lock says so. */}
              <ItemChangeNoticeLock
                changeNotices={changeNotices}
                isLocked={Boolean(current.changeOrderId)}
              >
                <DropdownMenuItem
                  destructive
                  disabled={!canEdit || Boolean(current.changeOrderId)}
                  onClick={discardModal.onOpen}
                >
                  <DropdownMenuIcon icon={<LuTrash2 />} />
                  {isTrial ? (
                    <Trans>Discard trial</Trans>
                  ) : (
                    <Trans>Discard draft</Trans>
                  )}
                </DropdownMenuItem>
              </ItemChangeNoticeLock>
            </>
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
        isTrial={isTrial}
        onClose={discardModal.onClose}
      />

      <ReleaseDialog
        open={activeMethodModal.isOpen}
        mode={action === "request" ? "request" : "activate"}
        makeMethodId={current.id}
        methodToReplace={current.id}
        name={nameOf(current)}
        nextRelease={current.nextRelease}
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

/** What New Version makes: the item's draft, a draft of an old version, or a trial. */
type NewVersionPurpose = "draft" | "revert" | "trial";

/** Why a menu item is off, under its name. */
function MenuNote({ children }: { children: string | null }) {
  if (!children) return null;
  return <span className="text-xs text-muted-foreground">{children}</span>;
}

/** Deleting a Draft or trial cannot be undone: it asks first. */
function DiscardVersionDialog({
  open,
  makeMethodId,
  isTrial,
  onClose
}: {
  open: boolean;
  makeMethodId: string;
  isTrial: boolean;
  onClose: () => void;
}) {
  // A refusal is toasted; success opens the version that stands in its place.
  const discard = useAction({ onSettled: onClose });
  return (
    <Modal open={open} onOpenChange={(next) => !next && onClose()}>
      <ModalContent>
        <ModalHeader>
          <ModalTitle>
            {isTrial ? (
              <Trans>Discard this trial</Trans>
            ) : (
              <Trans>Discard this draft</Trans>
            )}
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
  const { t } = useLingui();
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
              {purpose === "trial" ? (
                <Trans>New trial</Trans>
              ) : purpose === "revert" ? (
                <Trans>Revert to this version</Trans>
              ) : (
                <Trans>New Version</Trans>
              )}
            </ModalTitle>
            <ModalDescription>
              {purpose === "trial" ? (
                <Trans>
                  A trial is a copy of this version to change and run on its own
                  jobs. Nothing else uses it. Promote it to the draft to release
                  it, or discard it.
                </Trans>
              ) : purpose === "revert" ? (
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
              {/* Mounted only for a trial: an empty name would make a draft. */}
              {purpose === "trial" && (
                <Input
                  name="trialName"
                  label={t`Trial name`}
                  placeholder={t`For example: Torque at 28 N·m`}
                  maxLength={60}
                  isRequired
                />
              )}
              {purpose !== "trial" && (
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
              )}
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
              {purpose === "trial" ? (
                <Trans>Start trial</Trans>
              ) : purpose === "revert" ? (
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
