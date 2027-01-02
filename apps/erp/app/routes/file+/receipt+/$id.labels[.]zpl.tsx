// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { Permissions } from "@carbon/database/access";
import { generateProductLabelZPL } from "@carbon/documents/zpl";
import { loadProductLabelItems } from "@carbon/lib/item-print-facts.server";
import { getCompanyLogoForLabel } from "@carbon/lib/label-company.server";
import { compareLabelItems, labelSizes } from "@carbon/utils/labels";
import { redirect } from "@carbon/utils/redirect";
import type { TrackedEntityAttributes } from "@carbon/utils/types";
import type { LoaderFunctionArgs } from "react-router";
import { getReceiptTracking } from "~/modules/inventory/inventory.utils";
import {
  getDocumentTemplateConfig,
  resolveLabelLogo
} from "~/modules/settings/settings.service";
import { path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client, role, companyId, api } = await authorize(
    request,
    Permissions.Inventory.Receipts.View
  );

  const { id } = params;
  if (!id) throw new Error("Could not find id");

  const [companySettings, receiptLineTracking] = await Promise.all([
    api.settings.getCompanySettings({}),
    getReceiptTracking(client, id, companyId)
  ]);

  if (receiptLineTracking.error) {
    throw new Error("Failed to load the receipt's tracked entities");
  }

  const url = new URL(request.url);
  const labelParam = url.searchParams.get("labelSize");
  const lineIdParam = url.searchParams.get("lineId");
  const labelSizeId =
    labelParam || companySettings.data?.productLabelSize || "label2x1";

  // Find the label size configuration
  let labelSize = labelSizes.find((size) => size.id === labelSizeId);

  if (!labelSize) {
    throw new Error("Invalid label size");
  }

  if (!labelSize.zpl) {
    throw redirect(
      path.to.file.receiptLabelsPdf(id, {
        labelSize: labelSize.id,
        lineId: lineIdParam ?? undefined
      })
    );
  }

  let filteredTracking = receiptLineTracking.data;

  // Filter by lineId if provided
  if (lineIdParam) {
    filteredTracking =
      filteredTracking?.filter(
        (tracking) =>
          tracking.attributes &&
          (tracking.attributes as TrackedEntityAttributes)["Receipt Line"] ===
            lineIdParam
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
      `No items found for receipt ${id}${
        lineIdParam ? ` and line ${lineIdParam}` : ""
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
