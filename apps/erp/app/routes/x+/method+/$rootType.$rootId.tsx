// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { ITEM_TYPE_PAGES } from "@carbon/database/access";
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
import { LuArrowLeft } from "react-icons/lu";
import type { LoaderFunctionArgs, MetaFunction } from "react-router";
import { Link, useLoaderData } from "react-router";
import { usePermissions } from "~/hooks";
import {
  canEditChangeNoticeEngineering,
  changeNoticeLockedMessage,
  isChangeNoticeOpen,
  methodRootValidator
} from "~/modules/items/items.models";
import {
  type ChangeNoticeForItem,
  findChangeNoticesForItemOnce,
  getRevisionLock
} from "~/modules/items/items.service";
import {
  type MethodDocumentJson,
  methodDocumentFromJson
} from "~/modules/items/items.utils";
import { getReleaseLockFlags } from "~/modules/items/ui/Item/ReleaseLockAlert";
import { RequestsButton } from "~/modules/items/ui/MethodEditor/ChangeRequestsSheet";
import { HistoryButton } from "~/modules/items/ui/MethodEditor/HistorySheet";
import { useMethodRelease } from "~/modules/items/ui/MethodEditor/release-requests";
import {
  ReleaseLockBar,
  ReleaseRequestsButton
} from "~/modules/items/ui/MethodEditor/ReleaseRequestsSheet";
import { MethodEditorStoreProvider } from "~/modules/items/ui/MethodEditor/state/hooks";
import { correctionLevels } from "~/modules/items/ui/MethodEditor/state/reload";
import {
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

  // Hints only: a commit refuses a released method, and a change notice's
  // Draft once the notice is past engineering (`methodNotEditable`).
  let lockReason: "released" | "changeNotice" | null = null;
  let changeNoticeLock: string | null = null;
  // Open change notices on a part or tool lock its version actions, as on
  // the item's page (`useItemOpenChangeNotices`).
  let openChangeNotices: ChangeNoticeForItem[] = [];
  let changeNoticesUnavailable = false;
  if (root.type === "make") {
    const itemId = document.data.root.itemId;
    const itemType = document.data.root.itemType;
    const [revisionLock, makeMethod, changeNotices] = await Promise.all([
      getRevisionLock(client, { itemId, companyId }),
      api.items.getMakeMethodById({ makeMethodId: root.id }),
      findChangeNoticesForItemOnce(client, { itemId, companyId })
    ]);
    if (itemType === "Part" || itemType === "Tool") {
      openChangeNotices = (changeNotices.data ?? []).filter((co) =>
        isChangeNoticeOpen(co.status)
      );
      // Fail closed: a lookup that failed can't prove the item is free.
      changeNoticesUnavailable = !!changeNotices.error;
    }
    const owner = makeMethod.data?.changeOrderId;
    if (getReleaseLockFlags(revisionLock).isReleaseLocked)
      lockReason = "released";
    else if (owner) {
      // The notice's Draft is edited here until the notice locks engineering.
      // A pending approval also locks it; the commit refuses that one.
      const status = changeNotices.data?.find((co) => co.id === owner)?.status;
      if (!canEditChangeNoticeEngineering(status)) {
        lockReason = "changeNotice";
        changeNoticeLock = status ? changeNoticeLockedMessage(status) : null;
      }
    }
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
    lockReason,
    changeNoticeLock,
    openChangeNotices,
    changeNoticesUnavailable,
    versions: (makeMethods?.data ?? []).map(
      ({ id, version, status, versionLabel, nextRelease }) => ({
        id,
        version,
        status,
        versionLabel,
        nextRelease
      })
    ),
    jobId: root.type === "job" ? document.data.root.scope.jobId : null,
    jobLive: jobLive?.data ?? null,
    layout: getMethodEditorLayout(request)
  };
}

export default function MethodRoute() {
  const { t } = useLingui();
  const {
    root,
    document,
    correctionDocuments,
    draft,
    lockReason,
    changeNoticeLock,
    openChangeNotices,
    changeNoticesUnavailable,
    jobLive,
    approval,
    versions,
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
  // With a rule, a job's change is a proposal: viewing the method is enough to make one.
  const reason = !permissions.has({
    [page]: root.type === "job" && approval.required ? "View" : "Edit"
  }) ? (
    t`You can view this method but not change it.`
  ) : lockReason === "released" ? (
    t`This revision is released to production. Make a new revision to change it.`
  ) : lockReason === "changeNotice" ? (
    (changeNoticeLock ??
    t`A change notice owns this method. Change it through the notice.`)
  ) : lockedStatus ? (
    root.type === "make" ? (
      t`This version is ${head.status}, so it is read only. Make a new version to change it.`
    ) : (
      t`This method is ${head.status}, so it is read only.`
    )
  ) : releasePending && release.data ? (
    <ReleaseLockBar makeMethodId={root.id} state={release.data} />
  ) : null;

  const workspace = (
    <MethodEditorStoreProvider
      key={`${root.type}:${root.id}:${approval.resubmit?.requestId ?? ""}`}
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
                changeNoticeLock={{
                  changeNotices: openChangeNotices,
                  isLocked:
                    openChangeNotices.length > 0 || changeNoticesUnavailable
                }}
              />
            </span>
          ) : (
            <Badge variant="secondary">{head.status}</Badge>
          )
        }
        panels={jobLive ? jobMethodPanels : undefined}
        isDisabled={reason !== null}
        lockReason={reason ?? undefined}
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
                aria-label={t`Back to ${head.readableId}`}
                asChild
              >
                <Link to={backTo(root, head)}>
                  <LuArrowLeft className="size-4" aria-hidden />
                </Link>
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              <Trans>Back to {head.readableId}</Trans>
            </TooltipContent>
          </Tooltip>
        }
      />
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
