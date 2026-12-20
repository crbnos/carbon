// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import {
  canApproveRequest,
  getLatestApprovalRequestForDocument
} from "@carbon/ee/approvals.server";
import { redirect } from "@carbon/utils/redirect";
import {
  type LoaderFunctionArgs,
  useLoaderData,
  useParams
} from "react-router";
import { usePermissions } from "~/hooks";
import { getChangeRequestReview } from "~/modules/projects/projects.service";
import ChangeRequestReview from "~/modules/projects/ui/ChangeRequests/ChangeRequestReview";
import { getDatabaseClient } from "~/services/database.server";
import { path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client, companyId, userId } = await authorize(
    request,
    Permissions.Projects.Projects.View
  );

  const { projectId, crId } = params;
  if (!projectId) throw new Error("Could not find projectId");
  if (!crId) throw new Error("Could not find crId");

  const [review, latest] = await Promise.all([
    getChangeRequestReview(client, getDatabaseClient(), {
      companyId,
      projectId,
      changeRequestId: crId,
      userId
    }),
    getLatestApprovalRequestForDocument(
      getCarbonServiceRole(),
      "projectChangeRequest",
      crId
    )
  ]);
  if (review.error || !review.data) {
    throw redirect(
      path.to.projectChangeRequests(projectId),
      await flash(
        request,
        error(review.error, "Failed to load the change request", {
          projectId,
          changeRequestId: crId
        })
      )
    );
  }

  // With a pending approval request, only its approvers decide. Without one,
  // a user with Edit on Projects decides (the page reads the permission).
  const pending =
    latest.data && latest.data.companyId === companyId ? latest.data : null;
  const pendingApprover = pending
    ? await canApproveRequest(
        getCarbonServiceRole(),
        {
          amount: pending.amount,
          documentType: pending.documentType,
          companyId: pending.companyId
        },
        userId
      )
    : null;

  return { review: review.data, pendingApprover };
}

export default function ProjectChangeRequestRoute() {
  const { projectId } = useParams();
  if (!projectId) throw new Error("Could not find projectId");

  const { review, pendingApprover } = useLoaderData<typeof loader>();
  const permissions = usePermissions();
  const canUpdate = permissions.has(Permissions.Projects.Projects.Edit);

  return (
    <ChangeRequestReview
      key={review.changeRequest.id}
      projectId={projectId}
      review={review}
      canDecide={pendingApprover ?? canUpdate}
      canUpdate={canUpdate}
    />
  );
}
