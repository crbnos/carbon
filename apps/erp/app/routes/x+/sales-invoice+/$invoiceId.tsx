// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { dataOrThrow } from "@carbon/api/carbon.server";
import { error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { flash } from "@carbon/auth/session.server";
import { salesInvoiceSendsViaStripe } from "@carbon/database/invoice-automation";
import { createMappingService } from "@carbon/ee/accounting";
import { getExpectedLiquidation } from "@carbon/ee/contract-financing.server";
import { getLogger } from "@carbon/logger";
import { RecordOutlet, VStack } from "@carbon/react";
import { STRIPE_CONNECT_INTEGRATION } from "@carbon/stripe/send-sales-invoice.server";
import { DEFAULT_PAYMENT_TERM } from "@carbon/utils/calculate-due-date";
import { datetime } from "@carbon/utils/datetime";
import { invoiceEmailCc } from "@carbon/utils/invoice-send";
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
import { getDocumentForceDeleteData } from "~/modules/invoicing/invoicing.service";
import { canSendSalesInvoice } from "~/modules/invoicing/invoicing.utils";
import SalesInvoiceExplorer from "~/modules/invoicing/ui/SalesInvoice/SalesInvoiceExplorer";
import SalesInvoiceHeader from "~/modules/invoicing/ui/SalesInvoice/SalesInvoiceHeader";
import SalesInvoiceProperties from "~/modules/invoicing/ui/SalesInvoice/SalesInvoiceProperties";
import {
  getCustomer,
  getOpportunity,
  resolveSalesDocumentTaxes
} from "~/modules/sales/sales.service";
import { getCompanySettings } from "~/modules/settings/settings.service";
import { getDatabaseClient } from "~/services/database.server";
import { detailBreadcrumb, type Handle } from "~/utils/handle";
import { recordMeta } from "~/utils/meta";
import { path, requestReferrer } from "~/utils/path";

export const handle: Handle = {
  realtime: [
    { table: "salesInvoice", column: "id", param: "invoiceId" },
    { table: "salesInvoiceLine", column: "invoiceId", param: "invoiceId" },
    // The Shipping section: the post summary shows its cost.
    { table: "salesInvoiceShipment", column: "id", param: "invoiceId" },
    // What is applied to this invoice, and the payments behind it: voiding a
    // payment changes the payment row only.
    {
      table: "invoiceSettlement",
      column: "targetSalesInvoiceId",
      param: "invoiceId"
    },
    { table: "payment", column: "targetSalesInvoiceId", param: "invoiceId" }
  ],
  breadcrumb: detailBreadcrumb(
    { breadcrumb: msg`Sales Invoices`, to: path.to.invoicingSales },
    (data) => data?.salesInvoice?.invoiceId
  )
};

const logger = getLogger("erp", "sales-invoice");

export const meta: MetaFunction<typeof loader> = ({ data }) =>
  recordMeta(data?.salesInvoice?.invoiceId, "Sales Invoice");

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client, companyId, companyGroupId, userId, api } = await authorize(
    request,
    { "invoicing.salesInvoices": "View" }
  );

  const { invoiceId } = params;
  if (!invoiceId) throw new Error("Could not find invoiceId");

  const [salesInvoice, salesInvoiceLines, salesInvoiceShipment, forceDelete] =
    await Promise.all([
      api.invoicing.getSalesInvoice({ salesInvoiceId: invoiceId }),
      api.invoicing.getSalesInvoiceLines({ salesInvoiceId: invoiceId }),
      api.invoicing.getSalesInvoiceShipment({ salesInvoiceId: invoiceId }),
      // The Admin force-delete override (`force-delete+`).
      getDocumentForceDeleteData(getCarbonServiceRole(), getDatabaseClient(), {
        companyId,
        userId,
        documentType: "salesInvoice",
        documentId: invoiceId
      })
    ]);

  if (salesInvoice.error) {
    throw redirect(
      path.to.invoicingSales,
      await flash(
        request,
        error(salesInvoice.error, "Failed to load sales invoice")
      )
    );
  }

  const serviceRole = getCarbonServiceRole();
  const [
    customer,
    opportunity,
    companySettings,
    orgHasCredits,
    currency,
    tax,
    paymentTerm
  ] = await Promise.all([
    salesInvoice.data?.customerId
      ? getCustomer(client, salesInvoice.data.customerId)
      : null,
    salesInvoice.data?.opportunityId
      ? getOpportunity(client, salesInvoice.data.opportunityId)
      : null,
    getCompanySettings(serviceRole, companyId),
    api.invoicing.getCompanyHasOpenCredits({ side: "sales" }).then(dataOrThrow),
    salesInvoice.data?.currencyCode
      ? getCurrencyByCode(
          serviceRole,
          companyGroupId,
          salesInvoice.data.currencyCode
        )
      : null,
    resolveSalesDocumentTaxes(client, companyId, {
      document: "salesInvoice",
      documentId: invoiceId
    }),
    // The post dialog calculates the due date as its Invoice Date changes.
    // A user who can post the invoice can see its term.
    salesInvoice.data?.status === "Draft" && salesInvoice.data.paymentTermId
      ? serviceRole
          .from("paymentTerm")
          .select("daysDue, calculationMethod")
          .eq("companyId", companyId)
          .eq("id", salesInvoice.data.paymentTermId)
          .maybeSingle()
      : null
  ]);

  // What the send job copies when no CC is chosen, so the Send and Post
  // dialogs start with it: what the person keeps replaces it.
  const defaultCc = invoiceEmailCc({
    customerDefaultCc: customer?.data?.defaultCc ?? null,
    companyDefaultCc: companySettings.data?.defaultCustomerCc ?? null,
    receivablesEmail: companySettings.data?.accountsReceivableEmail || null
  });
  const defaultBcc = companySettings.data?.defaultInvoiceBcc ?? [];

  // Fetch Stripe invoice URL if this invoice was posted via Stripe
  let stripeInvoiceUrl: string | null = null;
  if (salesInvoice.data?.postingDate) {
    const mappingService = createMappingService(getDatabaseClient(), companyId);
    const mapping = await mappingService.getByEntity(
      "salesInvoice",
      invoiceId,
      STRIPE_CONNECT_INTEGRATION
    );
    if (mapping?.metadata) {
      const metadata = mapping.metadata as Record<string, unknown> | undefined;
      stripeInvoiceUrl =
        (metadata?.hostedInvoiceUrl as string | undefined) ?? null;
    }
  }

  // The send state is judged at the server's time, so the browser's clock
  // cannot offer Send early or hide it late.
  const asOf = datetime.timestamp();
  // Send goes through Stripe the way this invoice is sent; anything else
  // opens the email dialog.
  let sendsViaStripe = false;
  if (salesInvoice.data && canSendSalesInvoice(salesInvoice.data, asOf)) {
    try {
      sendsViaStripe = await salesInvoiceSendsViaStripe(
        serviceRole,
        companyId,
        salesInvoice.data
      );
    } catch (err) {
      logger.error("Failed to read the invoice's send mode", {
        companyId,
        invoiceId,
        error: err
      });
    }
  }

  // A delivery invoice of a financed contract: the liquidation the
  // government will take from it. Degrades to null without the feature.
  let expectedLiquidation: number | null = null;
  if (
    salesInvoice.data?.status &&
    !["Draft", "Voided", "Paid"].includes(salesInvoice.data.status)
  ) {
    try {
      const liquidation = await getExpectedLiquidation(
        client,
        getDatabaseClient(),
        { companyId, salesInvoiceId: invoiceId }
      );
      expectedLiquidation = liquidation?.amount ?? null;
    } catch (err) {
      logger.error("Failed to read the expected liquidation", {
        companyId,
        invoiceId,
        error: err
      });
    }
  }

  return {
    salesInvoice: salesInvoice.data,
    paymentTerm: paymentTerm?.error
      ? null
      : (paymentTerm?.data ?? DEFAULT_PAYMENT_TERM),
    expectedLiquidation,
    currency: currency?.data ?? null,
    salesInvoiceLines: salesInvoiceLines.data ?? [],
    salesInvoiceShipment: salesInvoiceShipment.data,
    files: salesInvoice.data?.opportunityId
      ? api.sales
          .getOpportunityDocuments({
            opportunityId: salesInvoice.data.opportunityId
          })
          .then(dataOrThrow)
      : Promise.resolve([]),
    opportunity: opportunity?.data ?? null,
    customer: customer?.data ?? null,
    defaultCc,
    defaultBcc,
    orgHasCredits,
    stripeInvoiceUrl,
    sendsViaStripe,
    asOf,
    // The tax a new line opens with (customer, ship-to, no item).
    resolvedTax: tax.data
      ? {
          taxCodeId: tax.data.document.taxCodeId,
          taxPercent: tax.data.document.taxPercent
        }
      : null,
    // The date the line forms read a picked code's rate on.
    taxDate: tax.data?.date ?? null,
    ...forceDelete
  };
}

export async function action({ request }: ActionFunctionArgs) {
  throw redirect(requestReferrer(request) ?? new URL(request.url).pathname);
}

export default function SalesInvoiceRoute() {
  const params = useParams();
  const { invoiceId } = params;
  if (!invoiceId) throw new Error("Could not find invoiceId");
  const data = useLoaderData<typeof loader>();

  return (
    <PanelProvider>
      <div className="flex flex-col h-[calc(100dvh-var(--topbar-height)-var(--content-inset))] overflow-hidden w-full">
        <SalesInvoiceHeader />
        <div className="flex h-[calc(100dvh-var(--topbar-height)-var(--header-height)-var(--content-inset))] overflow-hidden w-full">
          <div className="flex flex-grow overflow-hidden">
            <ResizablePanels
              explorer={<SalesInvoiceExplorer />}
              content={
                <div className="bg-card h-[calc(100dvh-var(--topbar-height)-var(--header-height)-var(--content-inset))] overflow-y-auto scrollbar-thin scrollbar-track-transparent scrollbar-thumb-accent w-full">
                  <VStack spacing={4} className="p-4">
                    <DocumentForceDeleteBanner
                      documentType="salesInvoice"
                      documentId={invoiceId}
                      readableId={data.salesInvoice.invoiceId ?? invoiceId}
                      status={data.salesInvoice.status ?? "Draft"}
                      forceDelete={data}
                    />
                    <RecordOutlet />
                  </VStack>
                </div>
              }
              properties={<SalesInvoiceProperties key={invoiceId} />}
            />
          </div>
        </div>
      </div>
    </PanelProvider>
  );
}
