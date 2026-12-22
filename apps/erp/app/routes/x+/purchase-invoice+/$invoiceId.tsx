// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { dataOrThrow } from "@carbon/api/carbon.server";
import { error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { getLogger } from "@carbon/logger";
import { RecordOutlet, VStack } from "@carbon/react";
import { datetime } from "@carbon/utils/datetime";
import { redirect } from "@carbon/utils/redirect";
import { msg } from "@lingui/core/macro";
import type {
  ActionFunctionArgs,
  LoaderFunctionArgs,
  MetaFunction
} from "react-router";
import { useLoaderData, useParams } from "react-router";
import { DocumentForceDeleteBanner } from "~/components/ForceDelete/DocumentForceDelete";
import { PanelProvider, ResizablePanels } from "~/components/Layout";
import { getCurrencyByCode } from "~/modules/accounting/accounting.service";
import {
  getDocumentForceDeleteData,
  purchaseInvoiceLedgerGap
} from "~/modules/invoicing/invoicing.service";
import { PurchaseInvoiceHeader } from "~/modules/invoicing/ui";
import PurchaseInvoiceExplorer from "~/modules/invoicing/ui/PurchaseInvoice/PurchaseInvoiceExplorer";
import PurchaseInvoiceProperties from "~/modules/invoicing/ui/PurchaseInvoice/PurchaseInvoiceProperties";
import {
  getSupplier,
  getSupplierInteraction
} from "~/modules/purchasing/purchasing.service";
import { getCompanyTimeZone } from "~/modules/shared/shared.service";
import { getDatabaseClient } from "~/services/database.server";
import { detailBreadcrumb, type Handle } from "~/utils/handle";
import { recordMeta } from "~/utils/meta";
import { path, requestReferrer } from "~/utils/path";

const logger = getLogger("erp", "purchase-invoice");

export const handle: Handle = {
  realtime: [
    { table: "purchaseInvoice", column: "id", param: "invoiceId" },
    { table: "purchaseInvoiceLine", column: "invoiceId", param: "invoiceId" },
    // What is applied to this invoice, and the payments behind it: voiding a
    // payment changes the payment row only.
    {
      table: "invoiceSettlement",
      column: "targetPurchaseInvoiceId",
      param: "invoiceId"
    },
    { table: "payment", column: "targetPurchaseInvoiceId", param: "invoiceId" }
  ],
  breadcrumb: detailBreadcrumb(
    { breadcrumb: msg`Purchasing Invoices`, to: path.to.invoicingPurchasing },
    (data) => data?.purchaseInvoice?.invoiceId
  )
};

export const meta: MetaFunction<typeof loader> = ({ data }) =>
  recordMeta(data?.purchaseInvoice?.invoiceId, "Purchase Invoice");

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client, companyId, companyGroupId, userId, api } = await authorize(
    request,
    Permissions.Invoicing.PurchaseInvoices.View
  );

  const { invoiceId } = params;
  if (!invoiceId) throw new Error("Could not find invoiceId");

  const [purchaseInvoice, purchaseInvoiceLines, purchaseInvoiceDelivery] =
    await Promise.all([
      api.invoicing.getPurchaseInvoice({ purchaseInvoiceId: invoiceId }),
      api.invoicing.getPurchaseInvoiceLines({ purchaseInvoiceId: invoiceId }),
      api.invoicing.getPurchaseInvoiceDelivery({ purchaseInvoiceId: invoiceId })
    ]);

  if (purchaseInvoice.error) {
    throw redirect(
      path.to.invoicingPurchasing,
      await flash(
        request,
        error(purchaseInvoice.error, "Failed to load purchase invoice")
      )
    );
  }

  // The tax a new line takes: the supplier's code (or bare percent), on the
  // invoice's date.
  const taxDate =
    purchaseInvoice.data?.dateIssued ??
    datetime.today(await getCompanyTimeZone(client, companyId)).toString();
  const [
    supplier,
    interaction,
    orgHasCredits,
    currency,
    rampMapping,
    rampBillLink,
    resolvedTax,
    forceDelete,
    ledgerPosting
  ] = await Promise.all([
    purchaseInvoice.data?.supplierId
      ? getSupplier(client, purchaseInvoice.data.supplierId)
      : null,
    getSupplierInteraction(client, purchaseInvoice.data.supplierInteractionId!),
    api.invoicing
      .getCompanyHasOpenCredits({ side: "purchase" })
      .then(dataOrThrow),
    purchaseInvoice.data?.currencyCode
      ? getCurrencyByCode(
          client,
          companyGroupId,
          purchaseInvoice.data.currencyCode
        )
      : null,
    // Ramp origin/sync badge. Read via the user-scoped client — if RLS denies
    // (or there is no mapping), fall back to null silently.
    client
      .from("externalIntegrationMapping")
      .select("id, externalId, metadata")
      .eq("companyId", companyId)
      .eq("integration", "ramp")
      .eq("entityType", "bill")
      .eq("entityId", invoiceId)
      .maybeSingle(),
    // Whether the menu offers linking to a Ramp bill, or removing that link.
    api.invoicing
      .getPurchaseInvoiceRampBillLinkOptions({ invoiceId })
      .then(dataOrThrow),
    api.accounting.resolveLineTaxes({
      source: "purchase",
      supplierId: purchaseInvoice.data?.supplierId,
      date: taxDate
    }),
    // The Admin force-delete override (`force-delete+`).
    getDocumentForceDeleteData(getCarbonServiceRole(), getDatabaseClient(), {
      companyId,
      userId,
      documentType: "purchaseInvoice",
      documentId: invoiceId
    }),
    // Post to GL: an Open invoice from before the cutover whose amount
    // never reached the GL. The stored status: the view's says Overdue for
    // an Open invoice past due. A failed read only hides the action.
    purchaseInvoice.data?.baseStatus === "Open"
      ? purchaseInvoiceLedgerGap(getDatabaseClient(), companyId, invoiceId)
          .then((gap) =>
            gap.eligible
              ? {
                  cutoverDate: gap.cutoverDate,
                  defaultPostingDate: gap.defaultPostingDate,
                  defaultOffsetAccountId: gap.defaultOffsetAccountId
                }
              : null
          )
          .catch((cause) => {
            logger.warning("Failed to read whether the invoice is in the GL", {
              invoiceId,
              error: cause
            });
            return null;
          })
      : null
  ]);

  return {
    purchaseInvoice: purchaseInvoice.data,
    currency: currency?.data ?? null,
    purchaseInvoiceLines: purchaseInvoiceLines.data ?? [],
    purchaseInvoiceDelivery: purchaseInvoiceDelivery.data,
    files: api.purchasing
      .getSupplierInteractionDocuments({
        interactionId: purchaseInvoice.data.supplierInteractionId!
      })
      .then(dataOrThrow),
    interaction: interaction.data,
    supplier: supplier?.data ?? null,
    orgHasCredits,
    rampMapping: rampMapping?.data ?? null,
    rampBillLink,
    resolvedTax: resolvedTax.data,
    taxDate,
    ledgerPosting,
    ...forceDelete
  };
}

export async function action({ request }: ActionFunctionArgs) {
  throw redirect(requestReferrer(request) ?? new URL(request.url).pathname);
}

export default function PurchaseInvoiceRoute() {
  const params = useParams();
  const { invoiceId } = params;
  if (!invoiceId) throw new Error("Could not find invoiceId");
  const data = useLoaderData<typeof loader>();

  return (
    <PanelProvider>
      <div className="flex flex-col h-[calc(100dvh-var(--topbar-height)-var(--content-inset))] overflow-hidden w-full">
        <PurchaseInvoiceHeader />
        <div className="flex h-[calc(100dvh-var(--topbar-height)-var(--header-height)-var(--content-inset))] overflow-hidden w-full">
          <div className="flex flex-grow overflow-hidden">
            <ResizablePanels
              explorer={<PurchaseInvoiceExplorer />}
              content={
                <div className="bg-card h-[calc(100dvh-var(--topbar-height)-var(--header-height)-var(--content-inset))] overflow-y-auto scrollbar-thin scrollbar-track-transparent scrollbar-thumb-accent w-full">
                  <VStack spacing={4} className="p-4">
                    <DocumentForceDeleteBanner
                      documentType="purchaseInvoice"
                      documentId={invoiceId}
                      readableId={data.purchaseInvoice.invoiceId ?? invoiceId}
                      status={data.purchaseInvoice.status ?? "Draft"}
                      forceDelete={data}
                    />
                    <RecordOutlet />
                  </VStack>
                </div>
              }
              properties={<PurchaseInvoiceProperties key={invoiceId} />}
            />
          </div>
        </div>
      </div>
    </PanelProvider>
  );
}
