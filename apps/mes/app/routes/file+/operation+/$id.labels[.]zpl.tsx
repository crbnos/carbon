// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { resolveLabelLogo } from "@carbon/documents/labels";
import { generateProductLabelZPL } from "@carbon/documents/zpl";
import { loadProductLabelItems } from "@carbon/lib/item-print-facts.server";
import { getCompanyLogoForLabel } from "@carbon/lib/label-company.server";
import { compareLabelItems, labelSizes } from "@carbon/utils/labels";
import { redirect } from "@carbon/utils/redirect";
import type { LoaderFunctionArgs } from "react-router";
import {
  getCompanySettings,
  getDocumentTemplateConfig
} from "#/services/inventory.service";
import { getTrackedEntitiesByOperationId } from "#/services/operations.service";
import { path } from "#/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client, role, companyId } = await authorize(request, {});

  const { id } = params;
  if (!id) throw new Error("Could not find id");

  const [companySettings, trackedEntities] = await Promise.all([
    getCompanySettings(client, companyId),
    getTrackedEntitiesByOperationId(client, id, companyId)
  ]);

  const url = new URL(request.url);
  const labelParam = url.searchParams.get("labelSize");
  const trackedEntityIdParam = url.searchParams.get("trackedEntityId");
  const labelSizeId =
    labelParam || companySettings.data?.productLabelSize || "label2x1";

  // Find the label size configuration
  let labelSize = labelSizes.find((size) => size.id === labelSizeId);

  if (!labelSize) {
    throw new Error("Invalid label size");
  }

  if (!labelSize.zpl) {
    throw redirect(
      path.to.file.operationLabelsPdf(id, {
        labelSize: labelSize.id,
        trackedEntityId: trackedEntityIdParam ?? undefined
      })
    );
  }

  let filteredTracking = trackedEntities.data;

  // Filter by trackedEntityId if provided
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

  if (!labelSize?.zpl) {
    throw new Error("Invalid label size or missing ZPL configuration");
  }

  const template = await getDocumentTemplateConfig(
    client,
    companyId,
    "trackingLabel"
  );

  const companyLogo = await getCompanyLogoForLabel(client, companyId);
  const logo = await resolveLabelLogo(companyLogo, template, labelSize);

  // Generate ZPL for each item
  const zplCommands = items.map((item) =>
    generateProductLabelZPL(item, labelSize, template, logo, companyLogo)
  );
  const zplOutput = zplCommands.join("\n");

  const headers = new Headers({
    "Content-Type": "application/zpl",
    "Content-Disposition": `attachment; filename="labels-${id}.zpl"`
  });

  return new Response(zplOutput, { status: 200, headers });
}
