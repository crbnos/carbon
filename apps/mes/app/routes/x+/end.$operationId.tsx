// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { jobCompletePermission } from "@carbon/api/postings";
import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { mustConfirmScan } from "@carbon/auth/middleware/security.server";
import { redirectBeforeLoaders } from "@carbon/utils/redirect";
import { useLingui } from "@lingui/react/macro";
import type {
  ActionFunctionArgs,
  LoaderFunctionArgs,
  MetaFunction
} from "react-router";
import { useLoaderData } from "react-router";
import { ScannedOperationConfirmation } from "#/components/ScannedOperationConfirmation";
import { getDatabaseClient } from "#/services/database.server";
import { erpPosting } from "#/services/erp";
import {
  endOperationByScan,
  scannedCompletion,
  scannedOperationConfirmation
} from "#/services/kanban-scan.server";
import { scannedKanbanId } from "#/utils/kanban";
import { recordMeta } from "#/utils/meta";

export const meta: MetaFunction<typeof loader> = ({ data }) =>
  recordMeta(
    [data?.operation.jobReadableId, data?.operation.description],
    "Complete"
  );

async function end(request: Request, operationId: string): Promise<Response> {
  // The kanban Complete card records what `x+/complete.tsx` records, under the
  // same gate: reaching the target closes the operation, as it does there.
  const { client, userId, companyId } = await authorize(
    request,
    jobCompletePermission
  );
  return endOperationByScan(
    {
      client,
      serviceRole: getCarbonServiceRole(),
      post: erpPosting,
      db: getDatabaseClient
    },
    { request, companyId, userId, operationId }
  );
}

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { operationId } = params;
  if (!operationId) throw new Error("Operation ID is required");

  // Writes on GET. A link opened from outside Carbon writes nothing: the
  // operator confirms from this page.
  if (mustConfirmScan(request)) {
    const { companyId } = await authorize(request, jobCompletePermission);
    const serviceRole = getCarbonServiceRole();
    const [operation, completion] = await Promise.all([
      scannedOperationConfirmation(serviceRole, {
        request,
        companyId,
        operationId
      }),
      scannedCompletion(serviceRole, { request, companyId, operationId })
    ]);
    return {
      operation,
      completion,
      kanbanId: scannedKanbanId(new URL(request.url))
    };
  }

  return end(request, operationId);
}

/**
 * A scan that writes ends in a redirect: it runs before the layout's loaders,
 * whose reads the redirect would throw away.
 */
export const middleware = [redirectBeforeLoaders(loader)];

/** The confirm on the page above, posted from this site. */
export async function action({ request, params }: ActionFunctionArgs) {
  const { operationId } = params;
  if (!operationId) throw new Error("Operation ID is required");
  return end(request, operationId);
}

export default function ConfirmEndRoute() {
  const { operation, completion, kanbanId } = useLoaderData<typeof loader>();
  const { t } = useLingui();

  const quantity = completion?.quantity ?? 0;
  const note =
    quantity > 0 && completion?.finishes
      ? t`Records ${quantity} and finishes the operation`
      : quantity > 0
        ? t`Records ${quantity}`
        : completion?.finishes
          ? t`Finishes the operation`
          : null;

  return (
    <ScannedOperationConfirmation
      operation={operation}
      kanbanId={kanbanId}
      note={note}
      confirmLabel={t`Complete`}
    />
  );
}
