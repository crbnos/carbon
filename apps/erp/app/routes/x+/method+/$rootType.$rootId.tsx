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
import { useMemo } from "react";
import { LuArrowLeft } from "react-icons/lu";
import type { LoaderFunctionArgs, MetaFunction } from "react-router";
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
import { releasesFirstVersion } from "~/modules/items/ui/Item/MethodVersionActions";
import { RequestsButton } from "~/modules/items/ui/MethodEditor/ChangeRequestsSheet";
import { HistoryButton } from "~/modules/items/ui/MethodEditor/HistorySheet";
import {
  type MethodConfiguration,
  MethodConfigurationProvider
} from "~/modules/items/ui/MethodEditor/InspectorRules";
import { ItemSearchChangeNotice } from "~/modules/items/ui/MethodEditor/ItemSearch";
import { useMethodRelease } from "~/modules/items/ui/MethodEditor/release-requests";
import {
  ReleaseLockBar,
  ReleaseRequestsButton
} from "~/modules/items/ui/MethodEditor/ReleaseRequestsSheet";
import { MethodEditorStoreProvider } from "~/modules/items/ui/MethodEditor/state/hooks";
import { correctionLevels } from "~/modules/items/ui/MethodEditor/state/reload";
import {
  NewJobsNotice,
  VersionActions,
  VersionPicker
} from "~/modules/items/ui/MethodEditor/VersionPicker";
import { Workspace } from "~/modules/items/ui/MethodEditor/Workspace";
import {
  JobLiveProvider,
  jobMethodPanels
} from "~/modules/production/ui/Jobs/JobMethodPanels";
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
  // `?edit=` reopens the author's returned request in the editor. Only a
  // job's method has change requests: an item's Draft saves directly.
  const editId = new URL(request.url).searchParams.get("edit");
  const [document, draft, jobLive, approval, editing] = await Promise.all([
    api.items.getMethodDocument({ root }),
    api.items.getMethodDraft({ root }),
    root.type === "job"
      ? api.production.getJobMethodLive({ jobMakeMethodId: root.id })
      : null,
    api.items.getMethodApprovalState({ root }),
    editId && root.type === "job"
      ? api.items.getMethodChangeRequest({
          requestId: editId,
          root: { type: root.type, id: root.id }
        })
      : null
  ]);
  if (
    document.error ||
    draft.error ||
    jobLive?.error ||
    approval.error ||
    editing?.error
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
            editing?.error,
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
    root.type === "make" && correctionIds.length > 0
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
    draft:
      returned && requestChanges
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

export default function MethodRoute() {
  const { t } = useLingui();
  const {
    root,
    document,
    correctionDocuments,
    draft,
    editability,
    editabilityUnavailable,
    affectedItemId,
    openChangeNotices,
    changeNoticesUnavailable,
    jobLive,
    approval,
    versions,
    configuration,
    layout
  } = useLoaderData<typeof loader>();
  const permissions = usePermissions();
  const head = document.root;

  const page =
    root.type === "quote"
      ? "sales.quotes"
      : root.type === "job"
        ? "production.jobs"
        : (ITEM_TYPE_PAGES[head.itemType ?? ""] ?? "parts.parts");
  // An item's Draft waiting on release approval is locked, so the approver
  // approves what they saw. The read also says if a rule gates its release.
  const release = useMethodRelease(root.type === "make" ? root.id : null);
  const releasePending =
    head.status === "Draft" && release.data?.request?.status === "Pending";
  const lockedStatus =
    root.type === "job"
      ? jobStatus.is("locked", head.status as never)
      : head.status !== "Draft";
  const lock = editability?.reason ?? null;
  const owner = editability?.changeNotice ?? null;
  const noticeLock =
    owner &&
    (lock === "changeNoticeApproval" ||
      lock === "changeNoticeLocked" ||
      lock === "changeNoticeUnreadable")
      ? owner
      : null;
  // With a rule, a job's change is a proposal: viewing the method is enough to make one.
  const reason = !permissions.has({
    [page]: root.type === "job" && approval.required ? "View" : "Edit"
  }) ? (
    t`You can view this method but not change it.`
  ) : editabilityUnavailable ? (
    t`This method's locks could not be checked, so it is read only. Reload to try again.`
  ) : noticeLock && lock ? (
    <ChangeNoticeLock notice={noticeLock} reason={lock} />
  ) : lock === "revisionLock" ? (
    t`This revision is released to production. Make a new revision to change it.`
  ) : lockedStatus ? (
    root.type === "make" ? (
      t`This version is ${head.status}, so it is read only. Make a new version to change it.`
    ) : (
      t`This method is ${head.status}, so it is read only.`
    )
  ) : releasePending && release.data ? (
    <ReleaseLockBar makeMethodId={root.id} state={release.data} />
  ) : lock === "releasePending" ? (
    t`This version is waiting for release approval, so it is read only.`
  ) : null;

  const changeNoticeLock = {
    changeNotices: openChangeNotices,
    isLocked: openChangeNotices.length > 0 || changeNoticesUnavailable
  };
  const ownerNotice =
    owner && !noticeLock ? <ChangeNoticeOwner notice={owner} /> : null;
  // A Draft's release is its own strip, but not while it waits on an approver:
  // the lock says so, with the request.
  const newJobsNotice =
    root.type === "make" && versions.length > 0 && !releasePending ? (
      <NewJobsNotice
        itemId={head.itemId}
        type={head.itemType as ItemType}
        versions={versions}
        current={root.id}
        changeNoticeLock={changeNoticeLock}
        ownedByChangeNotice={owner !== null}
      />
    ) : null;
  // Back to where the Draft is worked on: its change notice's affected item, else the record.
  const back =
    owner && affectedItemId
      ? {
          to: path.to.changeNoticeAffectedItem(owner.id, affectedItemId),
          label: owner.readableId ?? head.readableId
        }
      : { to: backTo(root, head), label: head.readableId };
  const backLabel = back.label;

  const canEditRules = permissions.has(Permissions.Parts.Parts.Edit);
  const rules = useMemo(
    () => configuration && { ...configuration, canEdit: canEditRules },
    [configuration, canEditRules]
  );
  const workspace = (
    <MethodEditorStoreProvider
      // A release raises its operations' versions, so the editor opens the
      // released document, not the Draft it was showing.
      key={`${root.type}:${root.id}:${head.status}:${approval.resubmit?.requestId ?? ""}`}
      root={root}
      head={{
        ...methodDocumentFromJson(document),
        ...(correctionDocuments && {
          levels: correctionLevels(correctionDocuments)
        })
      }}
      draft={draft}
      // A returned request is edited apart from the user's own draft.
      persist={!approval.resubmit}
    >
      <MethodConfigurationProvider value={rules}>
        <ItemSearchChangeNotice changeNoticeId={owner?.id ?? null}>
          <Workspace
            title={
              head.itemName
                ? `${head.readableId} · ${head.itemName}`
                : head.readableId
            }
            status={
              versions.length > 0 ? (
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
              ) : (
                <Badge variant="secondary">{head.status}</Badge>
              )
            }
            panels={jobLive ? jobMethodPanels : undefined}
            firstVersion={versions.length > 0 && releasesFirstVersion(versions)}
            isDisabled={reason !== null}
            lockReason={reason ?? undefined}
            notice={
              ownerNotice || newJobsNotice ? (
                <>
                  {ownerNotice}
                  {newJobsNotice}
                </>
              ) : undefined
            }
            layout={layout}
            approval={approval.required ? approval : undefined}
            actions={
              <>
                {root.type === "make"
                  ? (release.data?.approval.required || releasePending) && (
                      <ReleaseRequestsButton itemId={head.itemId} />
                    )
                  : approval.required && <RequestsButton approval={approval} />}
                <HistoryButton />
              </>
            }
            back={
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    isIcon
                    aria-label={t`Back to ${backLabel}`}
                    asChild
                  >
                    <Link to={back.to}>
                      <LuArrowLeft className="size-4" aria-hidden />
                    </Link>
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  <Trans>Back to {backLabel}</Trans>
                </TooltipContent>
              </Tooltip>
            }
          />
        </ItemSearchChangeNotice>
      </MethodConfigurationProvider>
    </MethodEditorStoreProvider>
  );
  return jobLive ? (
    <JobLiveProvider operations={jobLive.operations} job={jobLive.job}>
      {workspace}
    </JobLiveProvider>
  ) : (
    workspace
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
