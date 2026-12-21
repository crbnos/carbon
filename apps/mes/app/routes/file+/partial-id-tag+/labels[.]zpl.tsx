// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { resolveCompanyLabelLogo } from "@carbon/documents/labels";
import { generatePartialIdTagZPL } from "@carbon/documents/zpl";
import { labelSizes } from "@carbon/utils/labels";
import type { LoaderFunctionArgs } from "react-router";
import { getCompanyLogoForLabel } from "#/services/labelLogo.server";
import { readPartialIdTagDownload } from "#/services/partial-id-tags.server";
import { MES_URL } from "#/utils/path";

/** The new tags of a log as one ZPL file, one 4x6 label per Active tag. */
export async function loader({ request }: LoaderFunctionArgs) {
  const { companyId, userId } = await authorize(request, {});
  const serviceRole = getCarbonServiceRole();

  const download = await readPartialIdTagDownload(serviceRole, {
    request,
    companyId,
    userId,
    output: "ZPL"
  });
  if ("refused" in download) return download.refused;

  // The tag's layout is fixed at 4x6, whatever size the request names.
  const labelSize = labelSizes.find((size) => size.id === "label4x6");
  if (!labelSize?.zpl) throw new Error("Invalid label size");

  const logo = await resolveCompanyLabelLogo(
    await getCompanyLogoForLabel(serviceRole, companyId),
    labelSize
  );

  const zplOutput = download.labels
    .map((label) => generatePartialIdTagZPL(label, labelSize, MES_URL, logo))
    .join("\n");

  const headers = new Headers({
    "Content-Type": "application/zpl",
    "Content-Disposition": 'attachment; filename="partial-id-tags.zpl"'
  });
  return new Response(zplOutput, { status: 200, headers });
}
