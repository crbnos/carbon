// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { getLogger } from "@carbon/logger";
import type { LoaderFunctionArgs } from "react-router";
import { data } from "react-router";
import { z } from "zod";
import {
  getJobPartialIdTags,
  getUntaggedLogs
} from "#/services/partial-id-tags.service";
import type { PartialIdTag, UntaggedLog } from "#/services/types";

const logger = getLogger("mes", "partial-id-tags");

const partialIdTagsQuery = z.object({
  jobId: z.string().min(1),
  /** The operation on screen: its untagged logs by this operator, to tag. */
  jobOperationId: z.string().min(1).optional()
});

/**
 * A job's partial ID tags, newest first, for the MES tag list; with
 * `jobOperationId`, also the operator's own logs on it that no tag names
 * (`getUntaggedLogs`), which the list offers to tag.
 */
export async function loader({ request }: LoaderFunctionArgs) {
  // Any employee: an operator without the Jobs page lists the tags they made
  // (RLS reads a tag for any employee of its company).
  // The untagged logs are the caller's own: RLS reads a log for any employee.
  const { client, companyId, userId } = await authorize(request, {});

  const none: PartialIdTag[] = [];
  const noLogs: UntaggedLog[] = [];
  const query = partialIdTagsQuery.safeParse(
    Object.fromEntries(new URL(request.url).searchParams)
  );
  if (!query.success) {
    logger.warning("Invalid partial ID tags query", {
      companyId,
      issues: query.error.issues
    });
    return data({ tags: none, untagged: noLogs }, 400);
  }
  const { jobId, jobOperationId } = query.data;

  const [tags, untagged] = await Promise.all([
    getJobPartialIdTags(client, { companyId, jobId }),
    jobOperationId
      ? getUntaggedLogs(client, { companyId, jobOperationId, userId })
      : { data: noLogs, error: null }
  ]);
  if (tags.error) {
    logger.error("Failed to load the job's partial ID tags", {
      companyId,
      jobId,
      error: tags.error
    });
    return data({ tags: none, untagged: noLogs }, 500);
  }
  if (untagged.error) {
    logger.error("Failed to load the operator's untagged logs", {
      companyId,
      jobOperationId,
      error: untagged.error
    });
    return data({ tags: none, untagged: noLogs }, 500);
  }
  return { tags: tags.data, untagged: untagged.data };
}
