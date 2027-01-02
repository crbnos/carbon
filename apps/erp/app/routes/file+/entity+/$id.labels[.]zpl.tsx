// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { generateProductLabelZPL } from "@carbon/documents/zpl";
import { getCompanyLogoForLabel } from "@carbon/lib/label-company.server";
import { labelSizes } from "@carbon/utils/labels";
import { redirect } from "@carbon/utils/redirect";
import type { LoaderFunctionArgs } from "react-router";
import {
  getDocumentTemplateConfig,
  resolveLabelLogo
} from "~/modules/settings/settings.service";
import { path } from "~/utils/path";
import { getEntityLabelData } from "./labels.server";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client, role, companyId } = await authorize(request);
  const { id } = params;
  if (!id) throw new Error("Could not find id");

  const result = await getEntityLabelData(client, role, companyId, id);

  if (result.error) {
    return new Response(result.error, { status: 404 });
  }

  const { companySettings, labelItem } = result;

  const url = new URL(request.url);
  const labelParam = url.searchParams.get("labelSize");
  const labelSizeId =
    labelParam || companySettings?.data?.productLabelSize || "label2x1";

  const labelSize = labelSizes.find((size) => size.id === labelSizeId);

  if (!labelSize) {
    throw new Error("Invalid label size");
  }

  if (!labelSize.zpl) {
    throw redirect(
      path.to.file.trackedEntityLabelPdf(id, { labelSize: labelSize.id })
    );
  }

  const template = await getDocumentTemplateConfig(
    client,
    companyId,
    "trackingLabel"
  );

  const companyLogo = await getCompanyLogoForLabel(client, companyId);
  const logo = await resolveLabelLogo(companyLogo, template, labelSize);

  const zplOutput = generateProductLabelZPL(
    labelItem!,
    labelSize,
    template,
    logo,
    companyLogo
  );

  const headers = new Headers({
    "Content-Type": "application/zpl",
    "Content-Disposition": `attachment; filename="labels-${id}.zpl"`
  });

  return new Response(zplOutput, { status: 200, headers });
}
