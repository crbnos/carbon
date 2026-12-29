// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { Permissions } from "@carbon/database/access";
import { datetime } from "@carbon/utils/datetime";
import type { LoaderFunctionArgs } from "react-router";
import { renderRentalInvoicePreviewPdf } from "~/modules/sales/sales.pdf";
import { getRentalNextInvoice } from "~/modules/sales/sales.service";
import { getCompanyTimeZone } from "~/modules/shared/shared.service";
import { getDatabaseClient } from "~/services/database.server";

/** The invoice the next billing run will draft for an agreement, as a PDF,
 *  printed with the agreement's invoice edit as the run will copy it.
 *  Nothing is saved: the invoice is planned in memory and rendered. */
export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api, client, companyId, companyGroupId } = await authorize(
    request,
    Permissions.all(
      Permissions.Sales.RentalAgreements.View,
      Permissions.Invoicing.SalesInvoices.View
    )
  );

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

  return renderRentalInvoicePreviewPdf(client, {
    id,
    companyId,
    companyGroupId,
    asOf: next.asOf,
    lines: invoice.lines.map((line, index) => ({
      ...line,
      id: `preview-${index + 1}`
    }))
  });
}
