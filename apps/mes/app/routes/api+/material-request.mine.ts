// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { getLogger } from "@carbon/logger";
import type { LoaderFunctionArgs } from "react-router";
import { data } from "react-router";
import type { MyOpenMaterialRequest } from "#/services/material-request.service";
import { getMyOpenMaterialRequests } from "#/services/material-request.service";

const logger = getLogger("mes", "material-request-mine");

const NONE: MyOpenMaterialRequest[] = [];

/** The caller's own open requests at an operation, which they may cancel. */
export async function loader({ request }: LoaderFunctionArgs) {
  const { client, companyId, userId } = await authorize(request, {});

  const jobOperationId = new URL(request.url).searchParams.get(
    "jobOperationId"
  );
  if (!jobOperationId) return data({ requests: NONE }, 400);

  const requests = await getMyOpenMaterialRequests(client, {
    companyId,
    userId,
    jobOperationId
  });
  if (requests.error) {
    logger.error("Failed to load the operator's open material requests", {
      companyId,
      jobOperationId,
      error: requests.error
    });
    return data({ requests: NONE }, 500);
  }
  return { requests: requests.data };
}
