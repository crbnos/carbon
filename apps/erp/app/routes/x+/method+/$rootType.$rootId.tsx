// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { ITEM_TYPE_PAGES, Permissions } from "@carbon/database/access";
import { jobStatus } from "@carbon/database/lifecycle";
import {
  Badge,
  Button,
  Tooltip,
  TooltipContent,
  TooltipTrigger
} from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import XYFlowStyle from "@xyflow/react/dist/style.css?url";
import { type ReactNode, useMemo } from "react";
import { LuArrowLeft } from "react-icons/lu";
import type {
  LinksFunction,
  LoaderFunctionArgs,
  MetaFunction
} from "react-router";
import { Link, useLoaderData } from "react-router";
import { usePermissions } from "~/hooks";
import {
  isChangeNoticeOpen,
  methodRootValidator
} from "~/modules/items/items.models";
import {
  type ChangeNoticeForItem,
  findChangeNoticesForItemOnce,
  type getMakeMethodEditability,
  type MethodLockReason
} from "~/modules/items/items.service";
import {
  type MethodDocumentJson,
  methodDocumentFromJson
} from "~/modules/items/items.utils";
import type { ChangeNoticeStatus as ChangeNoticeStatusType } from "~/modules/items/types";
import ChangeNoticeStatus from "~/modules/items/ui/ChangeNotice/ChangeNoticeStatus";
import { releasesFirstVersion } from "~/modules/items/ui/Item/method-release";
import { RequestsButton } from "~/modules/items/ui/MethodEditor/ChangeRequestsSheet";
import { HistoryButton } from "~/modules/items/ui/MethodEditor/HistorySheet";
import {
  type MethodConfiguration,
  MethodConfigurationProvider
} from "~/modules/items/ui/MethodEditor/InspectorRules";
import { ItemSearchChangeNotice } from "~/modules/items/ui/MethodEditor/ItemSearch";
import { useMethodRelease } from "~/modules/items/ui/MethodEditor/release-requests";
import { ReleaseLockBar } from "~/modules/items/ui/MethodEditor/ReleaseRequestsSheet";
import { MethodEditorStoreProvider } from "~/modules/items/ui/MethodEditor/state/hooks";
import {
  correctionLevels,
  waitingHead
} from "~/modules/items/ui/MethodEditor/state/reload";
import {
  NewJobsNotice,
  VersionActions,
  VersionPicker
} from "~/modules/items/ui/MethodEditor/VersionPicker";
import {
  APPROVED_VIEW_PARAM,
  ApprovedViewNote
} from "~/modules/items/ui/MethodEditor/WaitingRequests";
import { Workspace } from "~/modules/items/ui/MethodEditor/Workspace";
import { jobMethodPanels } from "~/modules/production/ui/Jobs/job-method-panels";
import { JobLiveProvider } from "~/modules/production/ui/Jobs/JobMethodPanels";
import type { ItemType } from "~/modules/shared/types";
import type { Handle } from "~/utils/handle";
import { recordMeta } from "~/utils/meta";
import { path } from "~/utils/path";
import { getMethodEditorLayout } from "~/utils/resizable-panels";

/** A job's shop-floor tables, followed only when the method is a job's. */
const forJob =
  (column: "id" | "jobId") =>
  ({ data }: { data?: { jobId: string | null } }) =>
    data?.jobId ? `${column}=eq.${data.jobId}` : false;

/**
 * A link, not an import in the flow: an imported stylesheet is missing when the
 * editor is opened from another page, and the canvas stays blank.
 */
export const links: LinksFunction = () => [
  { rel: "stylesheet", href: XYFlowStyle }
];

export const handle: Handle = {
  appBarSubtitle: msg`Method`,
  realtime: [
    { table: "job", filter: forJob("id") },
    { table: "jobOperation", filter: forJob("jobId") },
    { table: "jobOperationStep", filter: forJob("jobId") },
    { table: "jobOperationStepRecord", filter: forJob("jobId") },
    { table: "productionEvent", filter: forJob("jobId") }
  ]
};

export const meta: MetaFunction<typeof loader> = ({ data }) =>
  recordMeta(data?.document.root.readableId, "Method");

export async function loader({ request, params }: LoaderFunctionArgs) {
  const parsed = methodRootValidator.safeParse({
    type: params.rootType,
    id: params.rootId
  });
  if (!parsed.success) throw new Response("Method not found", { status: 404 });
  const root = parsed.data;

  // The operations gate by the root: the item's page, the quote's or the job's.
  const { api, client, companyId, userId } = await authorize(request);
  // `?edit=` reopens the author's returned request in the editor.
  const { searchParams } = new URL(request.url);
  const editId = searchParams.get("edit");
  // The author's editor shows the requests they sent, but not where a returned
  // request is edited, nor in the approved view.
  const approvedView = searchParams.get(APPROVED_VIEW_PARAM) === "1";
  const [document, draft, jobLive, approval, editing, waiting] =
    await Promise.all([
      api.items.getMethodDocument({ root }),
      api.items.getMethodDraft({ root }),
      root.type === "job"
        ? api.production.getJobMethodLive({ jobMakeMethodId: root.id })
        : null,
      api.items.getMethodApprovalState({ root }),
      editId && root.type !== "quote"
        ? api.items.getMethodChangeRequest({
            requestId: editId,
            root: { type: root.type, id: root.id }
          })
        : null,
      root.type !== "quote" && !editId && !approvedView
        ? api.items.getWaitingMethod({ root: { type: root.type, id: root.id } })
        : null
    ]);
  if (
    document.error ||
    draft.error ||
    jobLive?.error ||
    approval.error ||
    editing?.error ||
    waiting?.error
  ) {
    throw redirect(
      path.to.authenticatedRoot,
      await flash(
        request,
        error(
          document.error ??
            draft.error ??
            jobLive?.error ??
            approval.error ??
            editing?.error ??
            waiting?.error,
          "Failed to load method"
        )
      )
    );
  }

  // An item's method is one of its versions; a quote's or a job's is the only one.
  const versions =
    root.type === "make"
      ? api.items.getMakeMethods({ itemId: document.data.root.itemId })
      : null;

  // The lock a commit enforces (`methodNotEditable`), read for the banner and
  // the read-only state. A failed read can't prove the method free: read only.
  let editability: MethodEditability | null = null;
  let editabilityUnavailable = false;
  // Open change notices on a part or tool lock its version actions, as on
  // the item's page (`useItemOpenChangeNotices`).
  let openChangeNotices: ChangeNoticeForItem[] = [];
  let changeNoticesUnavailable = false;
  // A configurable part's parameters and rules: its fields' rules are edited here.
  let configuration: Omit<MethodConfiguration, "canEdit"> | null = null;
  if (root.type === "make") {
    const itemId = document.data.root.itemId;
    const itemType = document.data.root.itemType;
    const [editable, changeNotices, configurable] = await Promise.all([
      api.items.getMethodEditability({ makeMethodId: root.id }),
      findChangeNoticesForItemOnce(client, { itemId, companyId }),
      itemType === "Part" ? readConfiguration(api, itemId) : null
    ]);
    configuration = configurable;
    editability = editable.error ? null : editable.data;
    editabilityUnavailable = !!editable.error;
    if (itemType === "Part" || itemType === "Tool") {
      openChangeNotices = (changeNotices.data ?? []).filter((co) =>
        isChangeNoticeOpen(co.status)
      );
      // Fail closed: a lookup that failed can't prove the item is free.
      changeNoticesUnavailable = !!changeNotices.error;
    }
  }

  // A Draft a change notice owns is edited from the notice's affected item:
  // the back link returns there. A failed read falls back to the item's page.
  const owner = editability?.changeNotice ?? null;
  let affectedItemId: string | null = null;
  if (owner) {
    const affected = await api.items.getChangeNoticeAffectedItems({
      changeNoticeId: owner.id
    });
    affectedItemId =
      affected.data?.find((a) => a.draftMakeMethodId === root.id)?.id ?? null;
  }

  // Each correction's own rows: edited in the same editor, saved in the same commit.
  const correctionIds = (document.data.correctionRows?.correction ?? []).map(
    (c) => c.id
  );
  const [makeMethods, correctionDocuments] = await Promise.all([
    versions,
    root.type === "make" && correctionIds.length > 0 && !waiting?.data
      ? api.items.getMethodCorrectionDocuments({
          makeMethodId: root.id,
          correctionIds
        })
      : null
  ]);
  if (correctionDocuments?.error) {
    throw redirect(
      path.to.authenticatedRoot,
      await flash(
        request,
        error(correctionDocuments.error, "Failed to load the corrections")
      )
    );
  }
  if (makeMethods?.error) {
    throw redirect(
      path.to.authenticatedRoot,
      await flash(
        request,
        error(makeMethods.error, "Failed to load the method's versions")
      )
    );
  }

  const returned =
    editing?.data &&
    editing.data.status === "Returned" &&
    editing.data.createdBy === userId
      ? editing.data
      : null;
  const requestChanges = returned?.changes as
    | { changes: never[]; baseValues: Record<string, unknown> }
    | undefined;

  return {
    root,
    document: document.data,
    correctionDocuments: correctionDocuments?.data ?? null,
    waiting: waiting?.data ?? null,
    approvedView,
    draft: approvedView
      ? null
      : returned && requestChanges
        ? {
            baseRevision: returned.baseRevision,
            changes: requestChanges.changes,
            baseValues: requestChanges.baseValues,
            updatedAt: returned.submittedAt
          }
        : draft.data.draft,
    approval: {
      ...approval.data,
      resubmit: returned
        ? { requestId: returned.id, readableId: returned.readableId }
        : undefined
    },
    editability,
    editabilityUnavailable,
    affectedItemId,
    openChangeNotices,
    changeNoticesUnavailable,
    versions: (makeMethods?.data ?? []).map(
      ({ id, version, status, versionLabel, nextRelease, changeOrderId }) => ({
        id,
        version,
        status,
        versionLabel,
        nextRelease,
        changeOrderId
      })
    ),
    jobId: root.type === "job" ? document.data.root.scope.jobId : null,
    jobLive: jobLive?.data ?? null,
    configuration,
    layout: getMethodEditorLayout(request)
  };
}

/**
 * The parameters and rules of a part that requires configuration; null for
 * any other part. A failed read leaves the rules out, not the editor.
 */
async function readConfiguration(
  api: Awaited<ReturnType<typeof authorize>>["api"],
  itemId: string
): Promise<Omit<MethodConfiguration, "canEdit"> | null> {
  const manufacturing = await api.items.getItemManufacturing({ id: itemId });
  if (!manufacturing.data?.requiresConfiguration) return null;
  const [parameters, rules] = await Promise.all([
    api.items.getConfigurationParameters({ itemId }),
    api.items.getConfigurationRules({ itemId })
  ]);
  if (parameters.error || rules.error) return null;
  return {
    itemId,
    parameters: parameters.data.parameters,
    groups: parameters.data.groups,
    rules: rules.data.map(({ field, code }) => ({ field, code }))
  };
}

type MethodData = ReturnType<typeof useLoaderData<typeof loader>>;
type MethodHead = MethodData["document"]["root"];

/** The page whose permission lets a user change the method. */
function methodPage(root: MethodData["root"], head: MethodHead) {
  if (root.type === "quote") return "sales.quotes";
  if (root.type === "job") return "production.jobs";
  return ITEM_TYPE_PAGES[head.itemType ?? ""] ?? "parts.parts";
}

const isNoticeLock = (lock: MethodLockReason | null) =>
  lock === "changeNoticeApproval" ||
  lock === "changeNoticeLocked" ||
  lock === "changeNoticeUnreadable";

/**
 * Why the method is read only, or null: the user's permission, then the
 * method's locks, then a release that waits on an approver.
 */
function useMethodLock({
  root,
  document,
  editability,
  editabilityUnavailable,
  approval,
  approvedView
}: MethodData) {
  const permissions = usePermissions();
  const head = document.root;
  // An item's Draft waiting on release approval is locked, so the approver
  // approves what they saw. The read also says if a rule gates its release.
  const release = useMethodRelease(root.type === "make" ? root.id : null);
  const releasePending =
    head.status === "Draft" && release.data?.request?.status === "Pending";
  const lock = editability?.reason ?? null;
  const owner = editability?.changeNotice ?? null;
  const noticeLock = owner && isNoticeLock(lock) ? owner : null;
  // With a rule, a change is a proposal: viewing the method is enough to make one.
  const canChange = permissions.has({
    [methodPage(root, head)]: approval.required ? "View" : "Edit"
  });
  const reason = useLockReason({
    root,
    head,
    canChange,
    editabilityUnavailable,
    lock,
    noticeLock,
    pendingRelease: releasePending ? release.data : undefined
  });
  return {
    releasePending,
    owner,
    noticeLock,
    reason: reason ?? (approvedView ? <ApprovedViewNote /> : null)
  };
}

function useLockReason({
  root,
  head,
  canChange,
  editabilityUnavailable,
  lock,
  noticeLock,
  pendingRelease
}: {
  root: MethodData["root"];
  head: MethodHead;
  canChange: boolean;
  editabilityUnavailable: boolean;
  lock: MethodLockReason | null;
  noticeLock: OwningChangeNotice | null;
  /** The release read of a Draft that waits on an approver. */
  pendingRelease: ReturnType<typeof useMethodRelease>["data"];
}): ReactNode {
  const { t } = useLingui();
  if (!canChange) return t`You can view this method but not change it.`;
  if (editabilityUnavailable)
    return t`This method's locks could not be checked, so it is read only. Reload to try again.`;
  if (noticeLock && lock)
    return <ChangeNoticeLock notice={noticeLock} reason={lock} />;
  if (lock === "revisionLock")
    return t`This revision is released to production. Make a new revision to change it.`;
  if (isLockedStatus(root, head))
    return root.type === "make"
      ? t`This version is ${head.status}, so it is read only. Make a new version to change it.`
      : t`This method is ${head.status}, so it is read only.`;
  if (pendingRelease)
    return <ReleaseLockBar makeMethodId={root.id} state={pendingRelease} />;
  if (lock === "releasePending")
    return t`This version is waiting for release approval, so it is read only.`;
  return null;
}

const isLockedStatus = (root: MethodData["root"], head: MethodHead) =>
  root.type === "job"
    ? jobStatus.is("locked", head.status as never)
    : head.status !== "Draft";

/** Back to where the Draft is worked on: its change notice's affected item, else the record. */
function backLink(
  root: MethodData["root"],
  head: MethodHead,
  owner: OwningChangeNotice | null,
  affectedItemId: MethodData["affectedItemId"]
) {
  return owner && affectedItemId
    ? {
        to: path.to.changeNoticeAffectedItem(owner.id, affectedItemId),
        backLabel: owner.readableId ?? head.readableId
      }
    : { to: backTo(root, head), backLabel: head.readableId };
}

function BackButton({ to, backLabel }: { to: string; backLabel: string }) {
  const { t } = useLingui();
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          isIcon
          aria-label={t`Back to ${backLabel}`}
          asChild
        >
          <Link to={to}>
            <LuArrowLeft className="size-4" aria-hidden />
          </Link>
        </Button>
      </TooltipTrigger>
      <TooltipContent>
        <Trans>Back to {backLabel}</Trans>
      </TooltipContent>
    </Tooltip>
  );
}

type ChangeNoticeLockState = {
  changeNotices: MethodData["openChangeNotices"];
  isLocked: boolean;
};

/** An item's versions with their actions; a quote's or job's method shows its status. */
function VersionStatus({
  root,
  head,
  versions,
  changeNoticeLock
}: {
  root: MethodData["root"];
  head: MethodHead;
  versions: MethodData["versions"];
  changeNoticeLock: ChangeNoticeLockState;
}) {
  if (versions.length === 0)
    return <Badge variant="secondary">{head.status}</Badge>;
  return (
    <span className="flex items-center gap-1">
      <VersionPicker versions={versions} current={root.id} />
      <VersionActions
        itemId={head.itemId}
        type={head.itemType as ItemType}
        versions={versions}
        current={root.id}
        changeNoticeLock={changeNoticeLock}
      />
    </span>
  );
}

/**
 * The lines under the header: the change notice that owns the Draft and lets
 * it be edited, and the version new jobs use.
 */
function methodNotice({
  root,
  head,
  versions,
  owner,
  ownerLocks,
  releasePending,
  changeNoticeLock
}: {
  root: MethodData["root"];
  head: MethodHead;
  versions: MethodData["versions"];
  owner: OwningChangeNotice | null;
  /** The owner's lock already names it. */
  ownerLocks: boolean;
  releasePending: boolean;
  changeNoticeLock: ChangeNoticeLockState;
}): ReactNode {
  const ownerNotice =
    owner !== null && !ownerLocks ? <ChangeNoticeOwner notice={owner} /> : null;
  // A Draft's release is its own strip, but not while it waits on an approver:
  // the lock says so, with the request.
  const showNewJobs =
    root.type === "make" && versions.length > 0 && !releasePending;
  if (!ownerNotice && !showNewJobs) return undefined;
  return (
    <>
      {ownerNotice}
      {showNewJobs && (
        <NewJobsNotice
          itemId={head.itemId}
          type={head.itemType as ItemType}
          versions={versions}
          current={root.id}
          changeNoticeLock={changeNoticeLock}
          ownedByChangeNotice={owner !== null}
        />
      )}
    </>
  );
}

/** The header's buttons: the requests an approval rule brings, and History. */
function MethodActions({
  showReleaseRequests,
  itemId,
  approval
}: {
  /** An item's method whose release a rule gates, or that waits on one. */
  showReleaseRequests: boolean;
  itemId: string;
  /** The approval its changes need, or that still has requests waiting; else null. */
  approval: MethodData["approval"] | null;
}) {
  return (
    <>
      <RequestsButton
        approval={approval}
        releasesOf={showReleaseRequests ? itemId : null}
      />
      <HistoryButton />
    </>
  );
}

/** The editor's store, a configurable part's rules and a job's live data, around the workspace. */
function MethodProviders({
  data: {
    root,
    document,
    correctionDocuments,
    draft,
    approval,
    waiting,
    approvedView,
    configuration,
    jobLive
  },
  changeNoticeId,
  children
}: {
  data: MethodData;
  /** The change notice that owns the Draft. */
  changeNoticeId: string | null;
  children: ReactNode;
}) {
  const permissions = usePermissions();
  const canEditRules = permissions.has(Permissions.Parts.Parts.Edit);
  const rules = useMemo(
    () => configuration && { ...configuration, canEdit: canEditRules },
    [configuration, canEditRules]
  );
  const editor = (
    <MethodEditorStoreProvider
      // A release raises its operations' versions, so the editor opens the
      // released document, not the Draft it was showing.
      key={`${root.type}:${root.id}:${document.root.status}:${approval.resubmit?.requestId ?? ""}:${approvedView}`}
      root={root}
      head={
        waiting
          ? waitingHead(waiting)
          : {
              ...methodDocumentFromJson(document),
              ...(correctionDocuments && {
                levels: correctionLevels(correctionDocuments)
              })
            }
      }
      draft={draft}
      // A returned request is edited apart from the user's own draft.
      persist={!approval.resubmit && !approvedView}
      onWaiting={approval.required && !approval.resubmit && !approvedView}
    >
      <MethodConfigurationProvider value={rules}>
        <ItemSearchChangeNotice changeNoticeId={changeNoticeId}>
          {children}
        </ItemSearchChangeNotice>
      </MethodConfigurationProvider>
    </MethodEditorStoreProvider>
  );
  return jobLive ? (
    <JobLiveProvider operations={jobLive.operations} job={jobLive.job}>
      {editor}
    </JobLiveProvider>
  ) : (
    editor
  );
}

export default function MethodRoute() {
  const data = useLoaderData<typeof loader>();
  const { root, approval, versions } = data;
  const head = data.document.root;
  const { releasePending, owner, noticeLock, reason } = useMethodLock(data);
  const changeNoticeLock = {
    changeNotices: data.openChangeNotices,
    isLocked: data.openChangeNotices.length > 0 || data.changeNoticesUnavailable
  };
  const isItemMethod = root.type === "make";

  return (
    <MethodProviders data={data} changeNoticeId={owner?.id ?? null}>
      <Workspace
        title={
          head.itemName
            ? `${head.readableId} · ${head.itemName}`
            : head.readableId
        }
        status={
          <VersionStatus
            root={root}
            head={head}
            versions={versions}
            changeNoticeLock={changeNoticeLock}
          />
        }
        panels={data.jobLive ? jobMethodPanels : undefined}
        firstVersion={versions.length > 0 && releasesFirstVersion(versions)}
        isDisabled={reason !== null}
        lockReason={reason ?? undefined}
        notice={methodNotice({
          root,
          head,
          versions,
          owner,
          ownerLocks: noticeLock !== null,
          releasePending,
          changeNoticeLock
        })}
        layout={data.layout}
        approval={approval.required || approval.resubmit ? approval : undefined}
        actions={
          <MethodActions
            showReleaseRequests={
              isItemMethod && (approval.required || releasePending)
            }
            itemId={head.itemId}
            approval={
              approval.required || approval.openCount > 0 ? approval : null
            }
          />
        }
        back={
          <BackButton {...backLink(root, head, owner, data.affectedItemId)} />
        }
      />
    </MethodProviders>
  );
}

function backTo(
  root: { type: "make" | "quote" | "job"; id: string },
  head: MethodDocumentJson["root"]
) {
  if (root.type === "job")
    return path.to.jobMakeMethod(head.scope.jobId, root.id);
  if (root.type === "quote")
    return path.to.quoteLineMakeMethod(
      head.scope.quoteId,
      head.scope.quoteLineId,
      root.id
    );
  if (head.itemType === "Tool") return path.to.toolMake(head.itemId, root.id);
  if (head.itemType === "Service")
    return path.to.serviceMake(head.itemId, root.id);
  return path.to.partMake(head.itemId, root.id);
}

type MethodEditability = NonNullable<
  Awaited<ReturnType<typeof getMakeMethodEditability>>
>;

type OwningChangeNotice = NonNullable<MethodEditability["changeNotice"]>;

function ChangeNoticeLink({ notice }: { notice: OwningChangeNotice }) {
  const { t } = useLingui();
  return (
    <Link
      to={path.to.changeNotice(notice.id)}
      className="font-medium text-foreground underline-offset-4 hover:underline"
    >
      {notice.readableId ?? t`its change notice`}
    </Link>
  );
}

function NoticeStatus({ notice }: { notice: OwningChangeNotice }) {
  return (
    <ChangeNoticeStatus status={notice.status as ChangeNoticeStatusType} />
  );
}

/** A Draft a change notice owns and lets you edit: which notice, and where it is. */
function ChangeNoticeOwner({ notice }: { notice: OwningChangeNotice }) {
  return (
    <span className="flex flex-wrap items-center gap-x-2">
      <span>
        <Trans>
          Part of change notice <ChangeNoticeLink notice={notice} />
        </Trans>
      </span>
      <NoticeStatus notice={notice} />
    </span>
  );
}

/** Why the notice that owns this Draft keeps it read only, with the way to the notice. */
function ChangeNoticeLock({
  notice,
  reason
}: {
  notice: OwningChangeNotice;
  reason: MethodLockReason;
}) {
  const link = <ChangeNoticeLink notice={notice} />;
  return (
    <span className="flex flex-wrap items-center gap-x-2">
      <span>
        {reason === "changeNoticeUnreadable" ? (
          <Trans>
            The change notice that owns this draft could not be read, so its
            lock could not be checked. The method is read only.
          </Trans>
        ) : reason === "changeNoticeApproval" ? (
          <Trans>
            Waiting for approval on {link}. This draft is read only until it is
            approved, rejected or withdrawn.
          </Trans>
        ) : notice.status === "Implementation" ? (
          <Trans>
            {link} is in Implementation, so this draft is read only. Reopen the
            notice to change it.
          </Trans>
        ) : (
          <Trans>{link} is closed, so this draft is read only.</Trans>
        )}
      </span>
      <NoticeStatus notice={notice} />
    </span>
  );
}
