// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { dataOrThrow, respond } from "@carbon/api/carbon.server";
import { assertIsPost, error, notFound } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { validationError, validator } from "@carbon/form";
import { type JSONContent, RecordOutlet } from "@carbon/react";
import { getItemReadableId } from "@carbon/utils/items";
import { redirect } from "@carbon/utils/redirect";
import { useLingui } from "@lingui/react/macro";
import {
  type ActionFunctionArgs,
  type LoaderFunctionArgs,
  useLoaderData,
  useParams
} from "react-router";
import { Fragment } from "react/jsx-runtime";
import { DeferredFiles } from "~/components";
import {
  isPurchaseInvoiceLocked,
  purchaseInvoiceLineValidator
} from "~/modules/invoicing/invoicing.models";
import { getPurchaseInvoice } from "~/modules/invoicing/invoicing.service";
import { PurchaseInvoiceLineForm } from "~/modules/invoicing/ui";
import { getLineChargeNumber } from "~/modules/projects/projects.service";
import {
  SupplierInteractionLineDocuments,
  SupplierInteractionLineNotes
} from "~/modules/purchasing/ui/SupplierInteraction";
import { useItems } from "~/stores";
import { getCustomFields, setCustomFields } from "~/utils/form";
import { requireUnlocked } from "~/utils/lockedGuard.server";
import { path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client, companyId, api } = await authorize(
    request,
    Permissions.Invoicing.PurchaseInvoices.View
  );

  const { lineId } = params;
  if (!lineId) throw notFound("lineId not found");

  const [purchaseInvoiceLine, chargeNumber] = await Promise.all([
    api.invoicing.getPurchaseInvoiceLine({ purchaseInvoiceLineId: lineId }),
    getLineChargeNumber(client, "purchaseInvoiceLine", lineId, companyId)
  ]);

  return {
    purchaseInvoiceLine: purchaseInvoiceLine?.data ?? null,
    chargeNumber: chargeNumber.data ?? null,
    files: api.purchasing
      .getSupplierInteractionLineDocuments({ lineId })
      .then(dataOrThrow)
  };
}

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);

  const { invoiceId, lineId } = params;
  if (!invoiceId) throw new Error("Could not find invoiceId");
  if (!lineId) throw new Error("Could not find lineId");

  // Check if PI is locked
  const { client: viewClient } = await authorize(
    request,
    Permissions.Invoicing.PurchaseInvoices.View
  );

  const purchaseInvoice = await getPurchaseInvoice(viewClient, invoiceId);
  if (purchaseInvoice.error) {
    throw redirect(
      path.to.purchaseInvoiceLine(invoiceId, lineId),
      await flash(
        request,
        error(purchaseInvoice.error, "Failed to load purchase invoice")
      )
    );
  }

  await requireUnlocked({
    request,
    isLocked: isPurchaseInvoiceLocked(purchaseInvoice.data?.status),
    redirectTo: path.to.purchaseInvoiceLine(invoiceId, lineId),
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

  const { id: _id, taxCodeId, ...d } = validation.data;

  // The operation checks the charge number and the order's funds, and
  // decides the line's tax.
  const result = await api.invoicing.updatePurchaseInvoiceLine({
    ...d,
    // A posted empty field clears the code; an absent one keeps it.
    ...(formData.has("taxCodeId") ? { taxCodeId: taxCodeId ?? "" } : {}),
    id: lineId,
    customFields: setCustomFields(formData)
  });

  return respond(request, result).redirect(
    path.to.purchaseInvoiceLine(invoiceId, lineId)
  );
}

export default function EditPurchaseInvoiceLineRoute() {
  const { t } = useLingui();
  const { invoiceId, lineId } = useParams();
  if (!invoiceId) throw notFound("invoiceId not found");
  if (!lineId) throw notFound("lineId not found");

  const [items] = useItems();
  const { purchaseInvoiceLine, chargeNumber, files } =
    useLoaderData<typeof loader>();

  const initialValues = {
    id: purchaseInvoiceLine?.id ?? undefined,
    invoiceId: purchaseInvoiceLine?.invoiceId ?? "",
    invoiceLineType: (purchaseInvoiceLine?.invoiceLineType ?? "Part") as "Part",
    itemId: purchaseInvoiceLine?.itemId ?? "",

    accountId: purchaseInvoiceLine?.accountId ?? "",
    assetId: purchaseInvoiceLine?.assetId ?? "",
    description: purchaseInvoiceLine?.description ?? "",
    quantity: purchaseInvoiceLine?.quantity ?? 1,
    supplierUnitPrice: purchaseInvoiceLine?.supplierUnitPrice ?? 0,
    supplierShippingCost: purchaseInvoiceLine?.supplierShippingCost ?? 0,
    supplierTaxAmount: purchaseInvoiceLine?.supplierTaxAmount ?? 0,
    exchangeRate: purchaseInvoiceLine?.exchangeRate ?? 1,
    purchaseUnitOfMeasureCode:
      purchaseInvoiceLine?.purchaseUnitOfMeasureCode ?? "",
    inventoryUnitOfMeasureCode:
      purchaseInvoiceLine?.inventoryUnitOfMeasureCode ?? "",
    conversionFactor: purchaseInvoiceLine?.conversionFactor ?? 1,
    storageUnitId: purchaseInvoiceLine?.storageUnitId ?? "",
    costCenterId: purchaseInvoiceLine?.costCenterId ?? "",
    taxCodeId: purchaseInvoiceLine?.taxCodeId ?? undefined,
    projectId: chargeNumber?.projectId ?? "",
    projectElementId: chargeNumber?.projectElementId ?? "",
    taxPercent: purchaseInvoiceLine?.taxPercent ?? 0,
    assetReadableId: (purchaseInvoiceLine as any)?.assetReadableId ?? "",
    assetName: (purchaseInvoiceLine as any)?.assetName ?? "",
    leaseId: purchaseInvoiceLine?.leaseId ?? "",
    leasePaymentId: purchaseInvoiceLine?.leasePaymentId ?? "",
    leaseReadableId: purchaseInvoiceLine?.leaseReadableId ?? "",
    ...getCustomFields(purchaseInvoiceLine?.customFields)
  };

  return (
    <Fragment key={purchaseInvoiceLine?.id}>
      <PurchaseInvoiceLineForm
        key={initialValues.id}
        initialValues={initialValues}
      />
      <SupplierInteractionLineNotes
        id={purchaseInvoiceLine?.id ?? ""}
        table="purchaseInvoiceLine"
        title={t`Notes`}
        subTitle={
          purchaseInvoiceLine?.invoiceLineType === "Fixed Asset"
            ? ((purchaseInvoiceLine as any)?.assetName ??
              purchaseInvoiceLine?.description ??
              "")
            : purchaseInvoiceLine?.invoiceLineType === "G/L Account"
              ? (purchaseInvoiceLine?.description ?? "")
              : (getItemReadableId(items, purchaseInvoiceLine?.itemId) ?? "")
        }
        internalNotes={purchaseInvoiceLine?.internalNotes as JSONContent}
      />

      <DeferredFiles resolve={files}>
        {(resolvedFiles) => (
          <SupplierInteractionLineDocuments
            files={resolvedFiles ?? []}
            id={invoiceId}
            lineId={lineId}
            type="Purchase Invoice"
          />
        )}
      </DeferredFiles>

      <RecordOutlet />
    </Fragment>
  );
}
