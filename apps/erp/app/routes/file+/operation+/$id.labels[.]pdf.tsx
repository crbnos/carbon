// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { ProductLabelPDF } from "@carbon/documents/pdf";
import { loadProductLabelItems } from "@carbon/lib/item-print-facts.server";
import { getCompanyLogoForLabel } from "@carbon/lib/label-company.server";
import { getLogger } from "@carbon/logger";
import { compareLabelItems, labelSizes } from "@carbon/utils/labels";
import { renderToStream } from "@react-pdf/renderer";
import type { LoaderFunctionArgs } from "react-router";
import {
  getDocumentTemplateConfig,
  resolveLabelLogo
} from "~/modules/settings/settings.service";

const logger = getLogger("erp", "id-labels-pdf");

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client, role, companyId, api } = await authorize(request);

  const { id } = params;
  if (!id) throw new Error("Could not find id");

  const [company, companySettings, trackedEntities] = await Promise.all([
    api.settings.getCompany({}),
    api.settings.getCompanySettings({}),
    api.inventory.getTrackedEntitiesByMakeMethodId({ jobMakeMethodId: id })
  ]);

  if (company.error) {
    logger.error("Failed to load the company", { error: company.error });
    throw new Error("Failed to load company");
  }

  // Get the label size from query params or default to avery5163
  const url = new URL(request.url);
  const labelParam = url.searchParams.get("labelSize");
  const trackedEntityIdParam = url.searchParams.get("trackedEntityId");
  const labelSizeId =
    labelParam || companySettings.data?.productLabelSize || "avery5163";

  let labelSize = labelSizes.find((size) => size.id === labelSizeId);

  if (!labelSize) {
    throw new Error("Invalid label size");
  }

  let filteredTracking = trackedEntities.data;

  // Filter by lineId if provided
  if (trackedEntityIdParam) {
    filteredTracking =
      filteredTracking?.filter(
        (tracking) => tracking.id === trackedEntityIdParam
      ) ?? [];
  }

  const items = (
    await loadProductLabelItems(
      { client, role, serviceRole: getCarbonServiceRole() },
      {
        companyId,
        trackedEntityIds: (filteredTracking ?? []).map(
          (tracking) => tracking.id
        )
      }
    )
  ).sort(compareLabelItems);

  if (!Array.isArray(items) || items.length === 0) {
    return new Response(
      `No items found for operation ${id}${
        trackedEntityIdParam
          ? ` and tracked entity ${trackedEntityIdParam}`
          : ""
      }`,
      { status: 404 }
    );
  }

  const template = await getDocumentTemplateConfig(
    client,
    companyId,
    "trackingLabel"
  );

  const companyLogo = await getCompanyLogoForLabel(client, companyId);
  const logo = await resolveLabelLogo(companyLogo, template, labelSize);

  const stream = await renderToStream(
    <ProductLabelPDF
      items={items ?? []}
      labelSize={labelSize}
      template={template}
      company={company.data as any}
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

  const headers = new Headers({
    "Content-Type": "application/pdf",
    "Content-Disposition": `inline; filename="${company.data.name} - Operation Labels.pdf"`
  });
  return new Response(new Uint8Array(body), { status: 200, headers });
}
