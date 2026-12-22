// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { getLogger } from "@carbon/logger";
import type { LoaderFunctionArgs } from "react-router";
import { data } from "react-router";
import { z } from "zod";
import { getJobPartialIdTags } from "#/services/partial-id-tags.service";
import type { PartialIdTag } from "#/services/types";

const logger = getLogger("mes", "partial-id-tags");

const partialIdTagsQuery = z.object({
  jobId: z.string().min(1)
});

/** A job's partial ID tags, newest first, for the MES tag list. */
export async function loader({ request }: LoaderFunctionArgs) {
  // Any employee: an operator without the Jobs page lists the tags they made
  // (RLS reads a tag for any employee of its company).
  const { client, companyId } = await authorize(request, {});

  const none: PartialIdTag[] = [];
  const query = partialIdTagsQuery.safeParse(
    Object.fromEntries(new URL(request.url).searchParams)
  );
  if (!query.success) {
    logger.warning("Invalid partial ID tags query", {
      companyId,
      issues: query.error.issues
    });
    return data({ tags: none }, 400);
  }

  const tags = await getJobPartialIdTags(client, {
    companyId,
    jobId: query.data.jobId
  });
  if (tags.error) {
    logger.error("Failed to load the job's partial ID tags", {
      companyId,
      jobId: query.data.jobId,
      error: tags.error
    });
    return data({ tags: none }, 500);
  }
  return { tags: tags.data };
}
