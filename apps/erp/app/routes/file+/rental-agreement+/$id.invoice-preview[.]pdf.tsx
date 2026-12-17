// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { datetime } from "@carbon/utils/datetime";
import { getPreferenceHeaders } from "@carbon/utils/headers";
import type { LoaderFunctionArgs } from "react-router";
import { rentalEarlyInvoiceValidator } from "~/modules/sales/sales.models";
import { renderRentalInvoicePreviewPdf } from "~/modules/sales/sales.pdf";
import { getCompanyTimeZone } from "~/modules/shared/shared.service";

/** The invoice "Invoice the next N periods" would draft, as a PDF, printed
 *  with the agreement's invoice edit. Nothing is saved. */
export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api, client, companyId, companyGroupId } = await authorize(request, {
    "sales.rentalAgreements": "Edit",
    "invoicing.salesInvoices": "Create"
  });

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
  if (preview.error || preview.data.lines.length === 0) {
    throw new Response(
      preview.error?.message ?? "Nothing is left to invoice.",
      { status: 404 }
    );
  }

  const timeZone = await getCompanyTimeZone(client, companyId);
  const { locale } = getPreferenceHeaders(request);
  return renderRentalInvoicePreviewPdf(client, {
    id,
    companyId,
    companyGroupId,
    locale,
    asOf: datetime.today(timeZone).toString(),
    lines: preview.data.lines.map((line, index) => ({
      ...line,
      id: `preview-${index + 1}`
    }))
  });
}
