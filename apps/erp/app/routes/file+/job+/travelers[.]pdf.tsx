// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { getPreferenceHeaders } from "@carbon/utils/headers";
import type { LoaderFunctionArgs } from "react-router";
import { renderTravelerPacketPdf } from "~/modules/production/production.pdf";
import { TRAVELER_PACKET_JOB_LIMIT } from "~/modules/production/production.utils";

/**
 * The traveler packet of the jobs in `?jobId=` (in that order): each make
 * method's traveler page, then its drawings and files, less the paths in
 * `?skip=`. Read as the service role (`getTravelerPacketJobs` says why).
 */
export async function loader({ request }: LoaderFunctionArgs) {
  const { companyId } = await authorize(request, {
    "production.jobs": "View"
  });
  const search = new URL(request.url).searchParams;
  const jobIds = [...new Set(search.getAll("jobId"))];
  if (jobIds.length === 0 || jobIds.length > TRAVELER_PACKET_JOB_LIMIT) {
    throw new Response(
      `Choose between 1 and ${TRAVELER_PACKET_JOB_LIMIT} jobs to print`,
      { status: 400 }
    );
  }

  const { body, fileName } = await renderTravelerPacketPdf(
    getCarbonServiceRole(),
    {
      companyId,
      jobIds,
      skip: search.getAll("skip"),
      locale: getPreferenceHeaders(request).locale
    }
  );

  return new Response(new Uint8Array(body), {
    status: 200,
    headers: new Headers({
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="${fileName}"`
    })
  });
}
