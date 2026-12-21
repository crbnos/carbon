// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { resolveCompanyLabelLogo } from "@carbon/documents/labels";
import { PartialIdTagPDF } from "@carbon/documents/pdf";
import { labelSizes } from "@carbon/utils/labels";
import { renderToStream } from "@react-pdf/renderer";
import type { LoaderFunctionArgs } from "react-router";
import { getCompanyLogoForLabel } from "#/services/labelLogo.server";
import { readPartialIdTagDownload } from "#/services/partial-id-tags.server";
import { MES_URL } from "#/utils/path";

/** The new tags of a log as one PDF, one 4x6 page per Active tag. */
export async function loader({ request }: LoaderFunctionArgs) {
  const { companyId, userId } = await authorize(request, {});
  const serviceRole = getCarbonServiceRole();

  const download = await readPartialIdTagDownload(serviceRole, {
    request,
    companyId,
    userId,
    output: "PDF"
  });
  if ("refused" in download) return download.refused;

  // The tag's layout is fixed at 4x6, whatever size the request names.
  const labelSize = labelSizes.find((size) => size.id === "label4x6");
  if (!labelSize) throw new Error("Invalid label size");

  const logo = await resolveCompanyLabelLogo(
    await getCompanyLogoForLabel(serviceRole, companyId),
    labelSize
  );

  const stream = await renderToStream(
    <PartialIdTagPDF
      labels={download.labels}
      labelSize={labelSize}
      baseUrl={MES_URL}
      logo={logo}
    />
  );

  const body: Buffer = await new Promise((resolve, reject) => {
    const buffers: Uint8Array[] = [];
    stream.on("data", (data) => {
      buffers.push(data);
    });
    stream.on("end", () => {
      resolve(Buffer.concat(buffers));
    });
    stream.on("error", reject);
  });

  const headers = new Headers({ "Content-Type": "application/pdf" });
  return new Response(new Uint8Array(body), { status: 200, headers });
}
