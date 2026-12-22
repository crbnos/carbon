// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { getLogger } from "@carbon/logger";
import { redirect } from "@carbon/utils/redirect";
import type { LoaderFunctionArgs } from "react-router";
import { getPartialIdTagJobId } from "#/services/partial-id-tags.service";
import { path } from "#/utils/path";

const logger = getLogger("mes", "partial-id-tag");

/** A partial ID tag's QR code opens here: it sends the operator to the tag's job. */
export async function loader({ request, params }: LoaderFunctionArgs) {
  // Any employee: a tag's QR opens its job for whoever scans it (RLS reads a
  // tag for any employee of its company).
  const { client, companyId } = await authorize(request, {});
  const { id } = params;
  if (!id) {
    logger.warning("Partial ID tag link refused: no id", { companyId });
    throw new Response("Partial ID tag not found", { status: 404 });
  }

  const tag = await getPartialIdTagJobId(client, { id, companyId });
  if (tag.error) {
    logger.error("Failed to read the partial ID tag", {
      companyId,
      partialIdTagId: id,
      error: tag.error
    });
    throw new Response("Failed to read the partial ID tag", { status: 500 });
  }
  if (!tag.data) {
    logger.warning("Partial ID tag link refused: not found", {
      companyId,
      partialIdTagId: id
    });
    throw new Response("Partial ID tag not found", { status: 404 });
  }
  throw redirect(path.to.jobDag(tag.data.jobId));
}
