// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { getDocumentEdit } from "@carbon/lib/document-edit.server";
import { datetime } from "@carbon/utils/datetime";
import { getPreferenceHeaders } from "@carbon/utils/headers";
import type { LoaderFunctionArgs } from "react-router";
import { renderRentalInvoicePreviewPdf } from "~/modules/sales/sales.pdf";
import { getRentalNextInvoice } from "~/modules/sales/sales.service";
import { rentalAgreementInvoiceEdit } from "~/modules/sales/sales.utils";
import { getCompanyTimeZone } from "~/modules/shared/shared.service";
import { getDatabaseClient } from "~/services/database.server";

/** The invoice the next billing run will draft for an agreement, as a PDF,
 *  printed with the agreement's invoice edit as the run will copy it.
 *  Nothing is saved: the invoice is planned in memory and rendered. */
export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api, client, companyId, companyGroupId } = await authorize(request, {
    "sales.rentalAgreements": "View",
    "invoicing.salesInvoices": "View"
  });

  const { id } = params;
  if (!id) throw new Error("Could not find id");

  const agreement = await api.sales.getRentalAgreement({
    rentalAgreementId: id
  });
  if (agreement.error || agreement.data?.companyId !== companyId) {
    throw new Response("The rental agreement could not be found.", {
      status: 404
    });
  }

  const timeZone = await getCompanyTimeZone(client, companyId);
  const next = await getRentalNextInvoice(getDatabaseClient(), {
    companyId,
    rentalAgreementId: id,
    today: datetime.today(timeZone).toString()
  });
  const role = new URL(request.url).searchParams.get("invoice");
  const invoice =
    next?.invoices.find((planned) => planned.role === role) ??
    next?.invoices[0];
  if (!next || !invoice) {
    throw new Response("This agreement has no upcoming invoice.", {
      status: 404
    });
  }

  const lines = invoice.lines.map((line, index) => ({
    ...line,
    id: `preview-${index + 1}`
  }));

  const saved = await getDocumentEdit(client, {
    companyId,
    documentType: "rentalAgreementInvoice",
    documentId: id
  });
  const edit = rentalAgreementInvoiceEdit(saved, lines);

  const { locale } = getPreferenceHeaders(request);
  const { body, fileName } = await renderRentalInvoicePreviewPdf(client, {
    companyId,
    companyGroupId,
    locale,
    rentalAgreementId: id,
    asOf: next.asOf,
    lines,
    edit
  });

  return new Response(new Uint8Array(body), {
    status: 200,
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="${fileName}"`
    }
  });
}
