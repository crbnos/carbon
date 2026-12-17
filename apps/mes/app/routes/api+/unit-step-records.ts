// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { getLogger } from "@carbon/logger";
import type { LoaderFunctionArgs } from "react-router";
import { data } from "react-router";
import { z } from "zod";
import { getUnitStepRecords } from "#/services/operations.service";
import type { UnitStepRecords } from "#/services/types";

const logger = getLogger("mes", "unit-step-records");

const unitStepRecordsQuery = z.object({
  operationId: z.string().min(1),
  trackedEntityId: z.string().min(1)
});

export async function loader({ request }: LoaderFunctionArgs) {
  const { client, companyId } = await authorize(request, {});

  const none: UnitStepRecords[] = [];
  const query = unitStepRecordsQuery.safeParse(
    Object.fromEntries(new URL(request.url).searchParams)
  );
  if (!query.success) return data({ operations: none }, 400);

  const operations = await getUnitStepRecords(client, {
    companyId,
    ...query.data
  });
  if (operations.error) {
    logger.error("Failed to load the unit's step records", {
      companyId,
      ...query.data,
      error: operations.error
    });
    return data({ operations: none }, 500);
  }
  if (!operations.data) return data({ operations: none }, 404);
  return { operations: operations.data };
}
