// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { resolveCompanyLabelLogo } from "@carbon/documents/labels";
import { generatePartialIdTagZPL } from "@carbon/documents/zpl";
import { loadPartialIdTagLabels } from "@carbon/lib/partial-id-tag-label.server";
import { labelSizes } from "@carbon/utils/labels";
import type { LoaderFunctionArgs } from "react-router";
import { getCompanyLogoForLabel } from "#/services/labelLogo.server";
import { MAX_PARTIAL_ID_TAGS } from "#/utils/partialIdTags";
import { MES_URL } from "#/utils/path";

/** The new tags of a log as one ZPL file, one 4x6 label per Active tag. */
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
  if (!labelSize?.zpl) throw new Error("Invalid label size");

  const logo = await resolveCompanyLabelLogo(
    await getCompanyLogoForLabel(serviceRole, companyId),
    labelSize
  );

  const zplOutput = labels
    .map((label) => generatePartialIdTagZPL(label, labelSize, MES_URL, logo))
    .join("\n");

  const headers = new Headers({
    "Content-Type": "application/zpl",
    "Content-Disposition": 'attachment; filename="partial-id-tags.zpl"'
  });
  return new Response(zplOutput, { status: 200, headers });
}
