// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { validationError, validator } from "@carbon/form";
import type { JSONContent } from "@carbon/react";
import { Spinner, VStack } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import { useLingui } from "@lingui/react/macro";
import { Suspense } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Await, useLoaderData, useParams } from "react-router";
import { DeferredFiles, Documents } from "~/components";
import { useRouteData } from "~/hooks";
import {
  isIssueLocked,
  issueValidator
} from "~/modules/quality/quality.models";
import { getIssue, updateIssue } from "~/modules/quality/quality.service";
import type { IssueAssociationNode } from "~/modules/quality/types";
import {
  ActionTasksList,
  AssociatedItemsList,
  CreateReworkJob,
  CreateSupplierReturn,
  IssueContent,
  ReviewersList
} from "~/modules/quality/ui/Issue";
import type { StorageItem } from "~/types";
import { setCustomFields } from "~/utils/form";
import { requireUnlocked } from "~/utils/lockedGuard.server";
import { path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client, api, companyId } = await authorize(
    request,
    Permissions.Quality.Issues.View,
    { bypassRls: true }
  );

  const { id } = params;
  if (!id) throw new Error("Could not find id");

  const nonConformance = await client
    .from("nonConformance")
    .select("*")
    .eq("id", id)
    .single();

  if (nonConformance.error) {
    throw new Error(nonConformance.error.message);
  }

  // bypassRls makes the service-role client, so the URL id is only proven to
  // name a row, not one in the caller's company. Mirror the parent issue
  // loader and reject a row from another company before returning it.
  if (nonConformance.data.companyId !== companyId) {
    throw redirect(path.to.issues);
  }

  return {
    nonConformance: nonConformance.data,
    actionTasks: api.quality.getIssueActionTasks({ id }),
    reviewers: api.quality.getIssueReviewers({ id })
  };
}

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId, userId } = await authorize(
    request,
    Permissions.Quality.Issues.Edit
  );

  const { id } = params;
  if (!id) throw new Error("Could not find id");

  const { client: viewClient } = await authorize(
    request,
    Permissions.Quality.Issues.View
  );
  const issue = await getIssue(viewClient, id);
  await requireUnlocked({
    request,
    isLocked: isIssueLocked(issue.data?.status),
    redirectTo: path.to.issue(id),
    message: "Cannot modify a closed issue. Reopen it first."
  });

  const formData = await request.formData();
  const validation = await validator(issueValidator).validate(formData);

  if (validation.error) {
    return validationError(validation.error);
  }

  if (!validation.data.nonConformanceId) {
    throw new Error("Could not find issue id");
  }

  const nonConformanceId = validation.data.nonConformanceId;
  if (!nonConformanceId) {
    throw new Error("Could not find issue id");
  }

  const result = await updateIssue(client, {
    id,
    companyId,
    nonConformanceId,
    name: validation.data.name,
    priority: validation.data.priority,
    source: validation.data.source,
    locationId: validation.data.locationId,
    nonConformanceTypeId: validation.data.nonConformanceTypeId,
    nonConformanceWorkflowId: validation.data.nonConformanceWorkflowId || null,
    openDate: validation.data.openDate,
    dueDate: validation.data.dueDate || null,
    closeDate: validation.data.closeDate || null,
    description: validation.data.description || null,
    quantity: validation.data.quantity ?? undefined,
    requiredActionIds: validation.data.requiredActionIds,
    approvalRequirements: validation.data.approvalRequirements,
    customFields: setCustomFields(formData),
    updatedBy: userId
  });
  if (result.error) {
    throw redirect(
      path.to.issue(id),
      await flash(request, error(result.error, "Failed to update issue"))
    );
  }

  throw redirect(
    path.to.issue(id),
    await flash(request, success("Updated issue"))
  );
}

export default function IssueDetailsRoute() {
  const { id } = useParams();
  if (!id) throw new Error("Could not find id");

  const { t } = useLingui();
  const { nonConformance, actionTasks, reviewers } =
    useLoaderData<typeof loader>();

  const routeData = useRouteData<{
    files: Promise<StorageItem[]>;
    suppliers: { supplierId: string; externalLinkId: string | null }[];
    associations: Promise<{
      items: IssueAssociationNode["children"];
      inspections: IssueAssociationNode["children"];
    }>;
  }>(path.to.issue(id));

  if (!routeData) throw new Error("Could not find issue data");

  return (
    <VStack spacing={4}>
      <IssueContent
        key={id}
        id={id}
        title={t`Description of Issue`}
        subTitle={nonConformance?.name}
        content={nonConformance?.content as JSONContent}
        isDisabled={isIssueLocked(nonConformance?.status)}
      />

      <Suspense
        fallback={
          <div className="flex min-h-[420px] w-full h-full rounded bg-gradient-to-tr from-background to-card items-center justify-center">
            <Spinner className="size-10" />
          </div>
        }
      >
        <Await resolve={routeData?.associations}>
          {(resolvedAssociations) => (
            <>
              <AssociatedItemsList
                associatedItems={resolvedAssociations?.items ?? []}
                isDisabled={isIssueLocked(nonConformance?.status)}
                isQuantityReadOnly={
                  (resolvedAssociations?.inspections ?? []).length > 0
                }
              />
              <CreateSupplierReturn
                issueId={id}
                hasReturnToSupplier={(resolvedAssociations?.items ?? []).some(
                  (item: { disposition?: string | null }) =>
                    item.disposition === "Return to Supplier"
                )}
                isDisabled={isIssueLocked(nonConformance?.status)}
              />
              <CreateReworkJob
                lines={resolvedAssociations?.items ?? []}
                isDisabled={isIssueLocked(nonConformance?.status)}
              />
            </>
          )}
        </Await>
      </Suspense>

      <DeferredFiles resolve={routeData?.files}>
        {(resolvedFiles) => (
          <Documents
            files={resolvedFiles}
            sourceDocument="Issue"
            sourceDocumentId={id}
            writeBucket="parts"
            writePage="quality.issues"
          />
        )}
      </DeferredFiles>

      <Suspense
        fallback={
          <div className="flex min-h-[420px] w-full h-full rounded bg-gradient-to-tr from-background to-card items-center justify-center">
            <Spinner className="size-10" />
          </div>
        }
      >
        <Await resolve={actionTasks}>
          {(resolvedTasks) => (
            <ActionTasksList
              tasks={resolvedTasks?.data ?? []}
              suppliers={routeData?.suppliers ?? []}
              isDisabled={isIssueLocked(nonConformance?.status)}
            />
          )}
        </Await>
      </Suspense>

      <Suspense
        fallback={
          <div className="flex min-h-[420px] w-full h-full rounded bg-gradient-to-tr from-background to-card items-center justify-center">
            <Spinner className="size-10" />
          </div>
        }
      >
        <Await resolve={reviewers}>
          {(resolvedReviewers) => (
            <ReviewersList
              reviewers={resolvedReviewers?.data ?? []}
              isDisabled={isIssueLocked(nonConformance?.status)}
            />
          )}
        </Await>
      </Suspense>
    </VStack>
  );
}
