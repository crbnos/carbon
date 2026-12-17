// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { getLogger } from "@carbon/logger";
import type { LoaderFunctionArgs } from "react-router";
import { data } from "react-router";
import { getTravelerPacketJobs } from "~/modules/production/production.service";
import { TRAVELER_PACKET_JOB_LIMIT } from "~/modules/production/production.utils";

const logger = getLogger("erp", "production");

/**
 * What the traveler packet of the jobs in `?jobId=` would print: each job's
 * make methods and the files after each one's page, for the Print Travelers
 * dialog. Read as the service role (`getTravelerPacketJobs` says why).
 */
export async function loader({ request }: LoaderFunctionArgs) {
  const { companyId } = await authorize(request, {
    "production.jobs": "View"
  });
  const jobIds = [
    ...new Set(new URL(request.url).searchParams.getAll("jobId"))
  ];
  if (jobIds.length === 0 || jobIds.length > TRAVELER_PACKET_JOB_LIMIT) {
    throw data(
      {
        error: `Choose between 1 and ${TRAVELER_PACKET_JOB_LIMIT} jobs to print`
      },
      { status: 400 }
    );
  }

  const packet = await getTravelerPacketJobs(
    getCarbonServiceRole(),
    companyId,
    jobIds
  );
  if (packet.error || !packet.data) {
    logger.error("Failed to list the traveler packet's files", {
      companyId,
      error: packet.error
    });
    throw data({ error: "Failed to list the jobs' files" }, { status: 500 });
  }
  return { jobs: packet.data };
}
