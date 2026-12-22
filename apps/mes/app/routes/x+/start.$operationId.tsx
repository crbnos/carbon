// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { postingGate } from "@carbon/api/postings";
import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { mustConfirmScan } from "@carbon/auth/middleware/security.server";
import { holdsGate } from "@carbon/database/access";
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
import {
  scannedOperationConfirmation,
  scanStartType,
  startOperationByScan
} from "#/services/kanban-scan.server";
import { scannedKanbanId } from "#/utils/kanban";
import { recordMeta } from "#/utils/meta";

// Starts a timer past RLS, as `x+/event.tsx` does.
const startGate = postingGate("operation-timer", "Start");

export const meta: MetaFunction<typeof loader> = ({ data }) =>
  recordMeta(
    [data?.operation.jobReadableId, data?.operation.description],
    "Start"
  );

async function start(request: Request, operationId: string): Promise<never> {
  const { userId, companyId, permissions } = await authorize(
    request,
    startGate
  );
  return startOperationByScan(
    {
      serviceRole: getCarbonServiceRole(),
      db: getDatabaseClient,
      permitted: (gate) => holdsGate(permissions, gate, companyId)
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
    const { companyId } = await authorize(request, startGate);
    const operation = await scannedOperationConfirmation(
      getCarbonServiceRole(),
      { request, companyId, operationId }
    );
    const url = new URL(request.url);
    return {
      operation,
      type: scanStartType(url),
      kanbanId: scannedKanbanId(url)
    };
  }

  return start(request, operationId);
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
  return start(request, operationId);
}

export default function ConfirmStartRoute() {
  const { operation, type, kanbanId } = useLoaderData<typeof loader>();
  const { t } = useLingui();
  const confirmLabel = {
    Setup: t`Start Setup`,
    Labor: t`Start Labor`,
    Machine: t`Start Machine`
  }[type];

  // A machine has one machine time: the start ends what runs there first.
  const note =
    type === "Machine" && operation.workCenterName
      ? t`Ends any Machine timer running on ${operation.workCenterName}`
      : null;

  return (
    <ScannedOperationConfirmation
      operation={operation}
      kanbanId={kanbanId}
      note={note}
      confirmLabel={confirmLabel}
    />
  );
}
