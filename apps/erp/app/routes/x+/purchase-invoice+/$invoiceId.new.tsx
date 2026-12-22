// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { respond } from "@carbon/api/carbon.server";
import { assertIsPost, error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { round } from "@carbon/database/precision";
import { validationError, validator } from "@carbon/form";
import { useRouteData } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import { type ActionFunctionArgs, useParams } from "react-router";
import { useUser } from "~/hooks";
import type { LineTaxDecision } from "~/modules/accounting/accounting.utils";
import {
  isPurchaseInvoiceLocked,
  purchaseInvoiceLineValidator
} from "~/modules/invoicing/invoicing.models";
import { getPurchaseInvoice } from "~/modules/invoicing/invoicing.service";
import type { PurchaseInvoice } from "~/modules/invoicing/types";
import { PurchaseInvoiceLineForm } from "~/modules/invoicing/ui";
import type { MethodItemType } from "~/modules/shared/types";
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
      path.to.purchaseInvoiceDetails(invoiceId),
      await flash(
        request,
        error(purchaseInvoice.error, "Failed to load purchase invoice")
      )
    );
  }

  await requireUnlocked({
    request,
    isLocked: isPurchaseInvoiceLocked(purchaseInvoice.data?.status),
    redirectTo: path.to.purchaseInvoiceDetails(invoiceId),
    message: "Cannot modify a confirmed purchase invoice."
  });

  const { api } = await authorize(
    request,
    Permissions.Invoicing.PurchaseInvoices.Create
  );

  const formData = await request.formData();
  const validation = await validator(purchaseInvoiceLineValidator).validate(
    formData
  );

  if (validation.error) {
    return validationError(validation.error);
  }

  const { id: _id, ...d } = validation.data;

  // The operation checks the charge number and the order's funds, and
  // decides the line's tax.
  const result = await api.invoicing.createPurchaseInvoiceLine({
    ...d,
    // The form posts the field: an empty one is a cleared code. A request
    // that does not takes the supplier's code.
    taxCodeId: formData.has("taxCodeId") ? (d.taxCodeId ?? "") : undefined,
    customFields: setCustomFields(formData, { isCreate: true })
  });

  return respond(request, result).redirect(
    path.to.purchaseInvoiceDetails(invoiceId)
  );
}

export default function NewPurchaseInvoiceLineRoute() {
  const { defaults } = useUser();
  const { invoiceId } = useParams();
  if (!invoiceId) throw new Error("Could not find purchase invoice id");
  const purchaseInvoiceData = useRouteData<{
    purchaseInvoice: PurchaseInvoice;
    resolvedTax: LineTaxDecision | null;
  }>(path.to.purchaseInvoice(invoiceId));

  if (!invoiceId) throw new Error("Could not find purchase invoice id");

  const initialValues = {
    invoiceId: invoiceId,
    // "Item" is the picker's generic mode, not a member of the line-type
    // enum; posting it failed validation with "Type is required".
    invoiceLineType: "Part" as MethodItemType,
    purchaseQuantity: 1,
    locationId:
      purchaseInvoiceData?.purchaseInvoice?.locationId ??
      defaults.locationId ??
      "",
    supplierUnitPrice: 0,
    supplierShippingCost: 0,
    supplierTaxAmount: 0,
    // The supplier's tax code, else its bare percent.
    taxCodeId: purchaseInvoiceData?.resolvedTax?.taxCodeId ?? undefined,
    taxPercent: round(purchaseInvoiceData?.resolvedTax?.taxPercent ?? 0),
    exchangeRate: purchaseInvoiceData?.purchaseInvoice?.exchangeRate ?? 1
  };

  return <PurchaseInvoiceLineForm initialValues={initialValues} />;
}
