// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { Permissions } from "@carbon/database/access";
import { getLogger } from "@carbon/logger";
import { datetime } from "@carbon/utils/datetime";
import type { LoaderFunctionArgs } from "react-router";
import { rentalEarlyInvoiceValidator } from "~/modules/sales/sales.models";
import { renderRentalInvoicePreviewPdf } from "~/modules/sales/sales.pdf";
import { getCompanyTimeZone } from "~/modules/shared/shared.service";

const logger = getLogger("erp", "rental-agreement", "pdf");

/** The invoice "Invoice the next N periods" would draft, as a PDF, printed
 *  with the agreement's invoice edit. Nothing is saved. */
export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api, client, companyId, companyGroupId } = await authorize(
    request,
    Permissions.all(
      Permissions.Sales.RentalAgreements.Edit,
      Permissions.Invoicing.SalesInvoices.Create
    )
  );

  const { id } = params;
  if (!id) throw new Error("Could not find id");
  const input = rentalEarlyInvoiceValidator.safeParse({
    periods: new URL(request.url).searchParams.get("periods")
  });
  if (!input.success) {
    throw new Response("Choose how many periods to invoice.", { status: 400 });
  }

  const preview = await api.sales.previewRentalAgreementInvoice({
    rentalAgreementId: id,
    periods: input.data.periods
  });
  // A refusal ("Nothing is left to invoice") is the person's to read; a
  // failed read is ours.
  if (preview.error?.category === "internal") {
    logger.error("Failed to preview the rental invoice", {
      companyId,
      rentalAgreementId: id,
      error: preview.error
    });
  }
  if (preview.error || preview.data.lines.length === 0) {
    throw new Response(
      preview.error?.message ?? "Nothing is left to invoice.",
      { status: 404 }
    );
  }

  const timeZone = await getCompanyTimeZone(client, companyId);
  return renderRentalInvoicePreviewPdf(client, {
    id,
    companyId,
    companyGroupId,
    asOf: datetime.today(timeZone).toString(),
    lines: preview.data.lines.map((line, index) => ({
      ...line,
      id: `preview-${index + 1}`
    }))
  });
}
