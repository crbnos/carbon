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
  isPurchaseInvoiceLocked,
  purchaseInvoiceDeliveryValidator
} from "~/modules/invoicing/invoicing.models";
import { getPurchaseInvoice } from "~/modules/invoicing/invoicing.service";
import { setCustomFields } from "~/utils/form";
import { requireUnlocked } from "~/utils/lockedGuard.server";
import { path } from "~/utils/path";

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);

  const { invoiceId } = params;
  if (!invoiceId) throw new Error("Could not find invoiceId");

  // Check if PI is locked
  const { client: viewClient } = await authorize(
    request,
    Permissions.Invoicing.PurchaseInvoices.View
  );

  const purchaseInvoice = await getPurchaseInvoice(viewClient, invoiceId);
  if (purchaseInvoice.error) {
    throw redirect(
      path.to.purchaseInvoice(invoiceId),
      await flash(
        request,
        error(purchaseInvoice.error, "Failed to load purchase invoice")
      )
    );
  }

  await requireUnlocked({
    request,
    isLocked: isPurchaseInvoiceLocked(purchaseInvoice.data?.status),
    redirectTo: path.to.purchaseInvoice(invoiceId),
    message: "Cannot modify a confirmed purchase invoice."
  });

  const { api } = await authorize(
    request,
    Permissions.Invoicing.PurchaseInvoices.Edit
  );

  const formData = await request.formData();
  const validation = await validator(purchaseInvoiceDeliveryValidator).validate(
    formData
  );

  if (validation.error) {
    return validationError(validation.error);
  }

  // The operation refuses the write once the invoice is not a Draft, even
  // if it was posted after the check above.
  const updatePurchaseInvoiceDelivery =
    await api.invoicing.upsertPurchaseInvoiceDelivery({
      ...validation.data,
      id: invoiceId,
      customFields: setCustomFields(formData)
    });
  if (updatePurchaseInvoiceDelivery.error) {
    throw redirect(
      path.to.purchaseInvoice(invoiceId),
      await flash(
        request,
        error(
          updatePurchaseInvoiceDelivery.error,
          "Failed to update purchase invoice delivery"
        )
      )
    );
  }

  throw redirect(
    path.to.purchaseInvoice(invoiceId),
    await flash(request, success("Updated purchase invoice delivery"))
  );
}
