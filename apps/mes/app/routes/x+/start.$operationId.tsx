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
    return { operation, type: scanStartType(new URL(request.url)) };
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
  const { operation, type } = useLoaderData<typeof loader>();
  const { t } = useLingui();
  const confirmLabel = {
    Setup: t`Start Setup`,
    Labor: t`Start Labor`,
    Machine: t`Start Machine`
  }[type];

  // What `startOperationByScan` ends at a Machine start: the work center's
  // Machine time (one machine time per machine), then this operation's Setup
  // and Labor timers, whoever runs them.
  const note =
    type !== "Machine"
      ? null
      : operation.workCenterName
        ? t`Ends any Machine timer running on ${operation.workCenterName}, and any Setup or Labor timer on this operation`
        : t`Ends any Setup or Labor timer on this operation`;

  return (
    <ScannedOperationConfirmation
      operation={operation}
      note={note}
      confirmLabel={confirmLabel}
    />
  );
}
