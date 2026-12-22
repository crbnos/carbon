// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { validationError, validator } from "@carbon/form";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs } from "react-router";
import {
  isSalesInvoiceLocked,
  salesInvoiceShipmentValidator
} from "~/modules/invoicing/invoicing.models";
import {
  getSalesInvoice,
  upsertSalesInvoiceShipment
} from "~/modules/invoicing/invoicing.service";
import { setCustomFields } from "~/utils/form";
import { requireUnlocked } from "~/utils/lockedGuard.server";
import { path } from "~/utils/path";

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);

  const { invoiceId } = params;
  if (!invoiceId) throw new Error("Could not find invoiceId");

  // Check if SI is locked
  const { client: viewClient } = await authorize(
    request,
    Permissions.Invoicing.SalesInvoices.View
  );

  const invoice = await getSalesInvoice(viewClient, invoiceId);
  if (invoice.error) {
    throw redirect(
      path.to.salesInvoice(invoiceId),
      await flash(request, error(invoice.error, "Failed to load sales invoice"))
    );
  }

  await requireUnlocked({
    request,
    isLocked: isSalesInvoiceLocked(invoice.data?.status),
    redirectTo: path.to.salesInvoice(invoiceId),
    message: "Cannot modify a locked sales invoice. Reopen it first."
  });

  const { client, companyId, userId } = await authorize(
    request,
    Permissions.Invoicing.SalesInvoices.Edit
  );

  const formData = await request.formData();
  const validation = await validator(salesInvoiceShipmentValidator).validate(
    formData
  );

  if (validation.error) {
    return validationError(validation.error);
  }

  const updateSalesInvoiceShipment = await upsertSalesInvoiceShipment(client, {
    ...validation.data,
    id: invoiceId,
    companyId,
    updatedBy: userId,
    customFields: setCustomFields(formData)
  });
  if (updateSalesInvoiceShipment.error) {
    throw redirect(
      path.to.salesInvoice(invoiceId),
      await flash(
        request,
        error(
          updateSalesInvoiceShipment.error,
          "Failed to update sales invoice shipping"
        )
      )
    );
  }

  throw redirect(
    path.to.salesInvoice(invoiceId),
    await flash(request, success("Updated sales invoice shipping"))
  );
}
