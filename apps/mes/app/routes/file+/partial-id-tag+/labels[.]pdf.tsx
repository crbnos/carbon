// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { resolveCompanyLabelLogo } from "@carbon/documents/labels";
import { PartialIdTagPDF } from "@carbon/documents/pdf";
import { loadPartialIdTagLabels } from "@carbon/lib/partial-id-tag-label.server";
import { labelSizes } from "@carbon/utils/labels";
import { renderToStream } from "@react-pdf/renderer";
import type { LoaderFunctionArgs } from "react-router";
import { getCompanyLogoForLabel } from "#/services/labelLogo.server";
import { MAX_PARTIAL_ID_TAGS } from "#/utils/partialIdTags";
import { MES_URL } from "#/utils/path";

/** The new tags of a log as one PDF, one 4x6 page per Active tag. */
export async function loader({ request }: LoaderFunctionArgs) {
  const { companyId } = await authorize(request, {});
  // As the service role, like the print queue: a tag prints the job's
  // customer, which an operator without Sales cannot read. Every read names
  // the company.
  const serviceRole = getCarbonServiceRole();

  const ids = [
    ...new Set(
      (new URL(request.url).searchParams.get("ids") ?? "")
        .split(",")
        .map((id) => id.trim())
        .filter(Boolean)
    )
  ].slice(0, MAX_PARTIAL_ID_TAGS);

  // A void tag is never printed again.
  const labels = (await loadPartialIdTagLabels(serviceRole, { companyId, ids }))
    .filter((label) => label.status === "Active")
    .map(({ status: _status, ...label }) => label);
  if (labels.length === 0) {
    return new Response("No partial ID tags found", { status: 404 });
  }

  // The tag's layout is fixed at 4x6, whatever size the request names.
  const labelSize = labelSizes.find((size) => size.id === "label4x6");
  if (!labelSize) throw new Error("Invalid label size");

  const logo = await resolveCompanyLabelLogo(
    await getCompanyLogoForLabel(serviceRole, companyId),
    labelSize
  );

  const stream = await renderToStream(
    <PartialIdTagPDF
      labels={labels}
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
