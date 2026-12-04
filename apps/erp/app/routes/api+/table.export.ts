// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { trigger } from "@carbon/jobs";
import { getLogger } from "@carbon/logger";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";
import { z } from "zod";
import {
  getListDefinition,
  uncoveredExportColumns
} from "~/utils/list-registry/index.server";
import { newTableExportId, type TableJobRefusal } from "~/utils/table-jobs";
import { startTableJob } from "~/utils/table-jobs.server";

const logger = getLogger("erp", "table-export");

export const config = {
  runtime: "nodejs"
};

const exportRequestValidator = z.object({
  listKey: z.string().min(1),
  search: z.string().max(10_000),
  columns: z
    .array(
      z.object({
        key: z.string().min(1),
        label: z.string(),
        computed: z.boolean().optional()
      })
    )
    .min(1)
    .max(500)
});

/**
 * POST `{ listKey, search, columns: [{ key, label }] }` — starts the background
 * CSV export of a registered list (the Table's Download button, past 1,000
 * rows). Answers `{ success: true }`, or `{ error }` with 400 (bad request,
 * unknown list), 409 (an export of the company is already running; the text
 * says how long its lock can still hold) or 500. The file is served by
 * `api+/table.export.$exportId.ts`, to the requester only.
 */
export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);

  const body = exportRequestValidator.safeParse(
    await request.json().catch(() => null)
  );
  if (!body.success) {
    return data(
      {
        error: "The export request is not valid",
        refusal: { code: "not-started" } satisfies TableJobRefusal
      },
      { status: 400 }
    );
  }
  const { listKey, search, columns } = body.data;

  const definition = getListDefinition(listKey);
  if (!definition) {
    logger.error("Export requested for an unknown list", { listKey });
    return data(
      {
        error: "This list cannot be exported",
        refusal: { code: "not-supported" } satisfies TableJobRefusal
      },
      { status: 400 }
    );
  }

  const { companyId, userId, caller } = await authorize(
    request,
    definition.gate
  );
  const uncovered = uncoveredExportColumns(definition, columns);
  if (uncovered.length > 0) {
    // The file still goes out, with the raw value in these columns.
    logger.warning("Background export has columns its list cannot compute", {
      listKey,
      columns: uncovered
    });
  }
  // The job reads as a person (an API key's would be its creator, with the creator's rights).
  if (caller === "apiKey") {
    return data(
      {
        error: "An API key cannot start a background export",
        refusal: { code: "not-supported" } satisfies TableJobRefusal
      },
      { status: 403 }
    );
  }

  const exportId = newTableExportId(listKey);
  const refused = await startTableJob(
    "export",
    { companyId, jobId: exportId, log: { listKey } },
    () =>
      trigger("table-export", {
        companyId,
        userId,
        exportId,
        listKey,
        search,
        columns: columns.map(({ key, label }) => ({ key, label }))
      })
  );
  if (refused) {
    return data(
      { error: refused.message, refusal: refused.refusal },
      { status: refused.status }
    );
  }

  return data({ success: true });
}
