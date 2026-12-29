// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { dataOrThrow, respond } from "@carbon/api/carbon.server";
import { error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { toDocumentAmount } from "@carbon/database/accounting-currency";
import { validationError, validator } from "@carbon/form";
import { getLogger } from "@carbon/logger";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle
} from "@carbon/react";
import { datetime } from "@carbon/utils/datetime";
import { redirect } from "@carbon/utils/redirect";
import { Trans } from "@lingui/react/macro";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { NewRecordPage } from "~/components/NewRecordPage";
import { getDefaultAccounts } from "~/modules/accounting/accounting.service";
import { paymentValidator } from "~/modules/invoicing/invoicing.models";
import {
  checkDepositDocument,
  getDepositDocuments,
  getSeedableOpenInvoices,
  getSeededDiscounts
} from "~/modules/invoicing/invoicing.service";
import { PaymentForm } from "~/modules/invoicing/ui";
import { heldAdvanceCovering } from "~/modules/invoicing/ui/Payment/payment-logic";
import { getCompanyTimeZone } from "~/modules/shared/shared.service";
import { setCustomFields } from "~/utils/form";
import { newRecordMeta } from "~/utils/meta";
import { path } from "~/utils/path";

const logger = getLogger("erp", "payments");

export const meta = newRecordMeta("Payment");

/**
 * Loader pre-fills the form. Query params:
 *   customerId  -> seeds counterparty + paymentType=Receipt
 *   supplierId  -> seeds counterparty + paymentType=Disbursement
 *   invoiceId   -> one or more; their open balances, less any advance held
 *                  for their orders, are summed into the total and (on
 *                  submit) one application is seeded per invoice
 *   amount      -> fallback total when no invoiceId is supplied
 *   salesOrderId / rentalAgreementId / customerContractId -> seeds the
 *                  deposit document
 *   purchaseOrderId -> seeds the supplier prepayment's order
 *   financingRequestId -> the contract financing request the payment receives
 */
export async function loader({ request }: LoaderFunctionArgs) {
  const { client, companyId, companyGroupId, api } = await authorize(
    request,
    Permissions.Invoicing.Payments.Create
  );

  const url = new URL(request.url);
  const customerId = url.searchParams.get("customerId");
  const supplierId = url.searchParams.get("supplierId");
  const invoiceIds = url.searchParams.getAll("invoiceId");
  const amount = url.searchParams.get("amount");
  const salesOrderId = url.searchParams.get("salesOrderId");
  const rentalAgreementId = url.searchParams.get("rentalAgreementId");
  const customerContractId = url.searchParams.get("customerContractId");
  const purchaseOrderId = url.searchParams.get("purchaseOrderId");
  // A contract financing request this payment receives.
  const financingRequestId = url.searchParams.get("financingRequestId");

  const paymentType: "Receipt" | "Disbursement" = supplierId
    ? "Disbursement"
    : "Receipt";
  const partyId = paymentType === "Receipt" ? customerId : supplierId;

  const [company, defaults, depositDocuments] = await Promise.all([
    api.settings.getCompany({}),
    getDefaultAccounts(client, companyId),
    getDepositDocuments(client, companyId, [salesOrderId], [purchaseOrderId])
  ]);
  const bankAccount = defaults.data?.bankCashAccount ?? "";

  let currencyCode = company.data?.baseCurrencyCode ?? "";
  let exchangeRate = 1;
  let totalAmount = amount ? Number(amount) : 0;
  let heldAdvance = 0;

  // Resolved before seeding: the discount window is evaluated as of this date.
  const paymentDate = datetime
    .today(await getCompanyTimeZone(client, companyId))
    .toString();

  // When seeded from invoices, the total and currency come from the invoices
  // themselves (authoritative), not the URL amount.
  if (invoiceIds.length > 0 && partyId) {
    const open = await getSeedableOpenInvoices(
      client,
      companyId,
      paymentType,
      partyId
    );
    const selected = open.filter((inv) => invoiceIds.includes(inv.id ?? ""));
    if (selected.length > 0) {
      currencyCode = selected[0].currencyCode ?? currencyCode;
      exchangeRate = Number(selected[0].exchangeRate);
      if (selected.some((inv) => inv.currencyCode !== currencyCode))
        throw redirect(
          path.to.payments,
          await flash(
            request,
            error(null, "Selected invoices must use the same currency")
          )
        );
      const [configuration, discounts, funding] = await Promise.all([
        api.invoicing
          .getPaymentCurrencyConfiguration({ currencyCode })
          .then(dataOrThrow),
        // Net of any early-payment discount the invoice's terms grant as of
        // the payment date, so a "2/10 net 30" invoice paid today pre-fills
        // the discounted cash amount.
        getSeededDiscounts(
          client,
          companyId,
          companyGroupId,
          currencyCode,
          paymentDate,
          selected
        ),
        api.invoicing.getAvailableOnAccountCreditSources({
          party:
            paymentType === "Receipt"
              ? { paymentType, customerId: partyId }
              : { paymentType, supplierId: partyId },
          currencyCode
        })
      ]);
      // The prefill still works without the party's prior funding, at the full
      // balance: say so, or an advance paid twice has no trace.
      if (funding.error) {
        logger.warning("Seeding a payment without the party's held advances", {
          companyId,
          partyId,
          error: funding.error
        });
      }
      const due = selected.map((inv) => ({
        ...inv,
        cashDue: inv.remainingDocument - (discounts.get(inv.id ?? "") ?? 0)
      }));
      // A prepayment or deposit already held for an invoice's order is cash
      // the party has paid: asking for it again would leave it stranded on the
      // prepayment account. Seeding the applications draws it for the rest.
      heldAdvance = heldAdvanceCovering(
        due,
        funding.data?.sources ?? [],
        configuration.currencyDecimals
      );
      totalAmount = toDocumentAmount(
        due.reduce((sum, inv) => sum + inv.cashDue, 0) - heldAdvance,
        1,
        configuration.currencyDecimals
      );
    }
  }

  return {
    initialValues: {
      paymentId: "",
      paymentType,
      customerId: customerId ?? "",
      supplierId: supplierId ?? "",
      paymentDate,
      currencyCode,
      exchangeRate,
      totalAmount,
      bankAccount,
      reference: "",
      memo: "",
      salesOrderId: salesOrderId ?? "",
      rentalAgreementId: rentalAgreementId ?? "",
      customerContractId: customerContractId ?? "",
      purchaseOrderId: supplierId ? (purchaseOrderId ?? "") : ""
    },
    seedInvoiceIds: invoiceIds,
    heldAdvance,
    depositDocuments,
    financingRequestId
  };
}

export async function action(args: ActionFunctionArgs) {
  const { client, companyId } = await authorize(
    args.request,
    Permissions.Invoicing.Payments.Create
  );
  const input = await validator(paymentValidator).request(args);
  if ("invalid" in input) return input.invalid;
  // `createPayment` refuses the same deposit; checked here too so only that
  // refusal lands on the "Deposit for" field, and every other one is a toast.
  const depositError = await checkDepositDocument(
    client,
    companyId,
    input.data
  );
  if (depositError) {
    return validationError({ fieldErrors: { depositDocument: depositError } });
  }
  const formData = input.formData ?? new FormData();
  const { api } = await authorize(args.request);
  const result = await api.invoicing.createPayment({
    ...input.data,
    customFields: setCustomFields(formData, { isCreate: true }),
    // Set by the loader, so the action can seed applications without
    // reading the URL again.
    seedInvoiceIds: String(formData.get("seedInvoiceIds") ?? "")
      .split(",")
      .map((id) => id.trim())
      .filter(Boolean),
    // A payment made from a contract financing request receives that request.
    financingRequestId:
      String(formData.get("financingRequestId") ?? "") || undefined
  });
  if (!result.data) {
    return respond(args.request, result).redirect(path.to.paymentNew);
  }
  // The payment exists either way; a failed seed is applied by hand there.
  const { id, warning } = result.data;
  // A warning goes to the payment too: it was made, and staying on this form
  // would make a second one when it is saved again.
  return respond(args.request, {
    error: warning ? { message: warning } : null
  }).redirect(path.to.payment(id), {
    message: "Payment created",
    onError: path.to.payment(id)
  });
}

export default function NewPaymentRoute() {
  const {
    initialValues,
    seedInvoiceIds,
    heldAdvance,
    depositDocuments,
    financingRequestId
  } = useLoaderData<typeof loader>();
  return (
    <NewRecordPage>
      <Card>
        <CardHeader>
          <CardTitle aria-level={1}>
            <Trans>New Payment</Trans>
          </CardTitle>
          <CardDescription>
            <Trans>
              Record a customer payment, supplier payment, refund, or employee
              reimbursement. Applications to invoices, memos or reimbursements
              are added after the payment is created.
            </Trans>
          </CardDescription>
        </CardHeader>
        <CardContent className="@container">
          <PaymentForm
            initialValues={initialValues}
            seedInvoiceIds={seedInvoiceIds}
            heldAdvance={heldAdvance}
            depositDocuments={depositDocuments}
            financingRequestId={financingRequestId ?? undefined}
          />
        </CardContent>
      </Card>
    </NewRecordPage>
  );
}
