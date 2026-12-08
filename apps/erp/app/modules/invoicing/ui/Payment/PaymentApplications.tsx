// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { round } from "@carbon/database/precision";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Table,
  Tbody,
  Td,
  Tfoot,
  Th,
  Thead,
  Tr
} from "@carbon/react";
import { SCALE_FORMAT } from "@carbon/utils/format";
import { Trans } from "@lingui/react/macro";
import { useNumberFormatter } from "@react-aria/i18n";
import { DateTime, Hyperlink } from "~/components";
import Money from "~/components/Money";
import { path } from "~/utils/path";
import {
  aggregateApplications,
  type PaymentApplication,
  unappliedPaymentCash
} from "./payment-logic";

type PaymentApplicationsProps = {
  isRefund?: boolean;
  isDepositRefund?: boolean;
  isDeposit?: boolean;
  // An employee payee: every target is a reimbursement.
  isReimbursement?: boolean;
  applications: PaymentApplication[];
  paymentTotal: number;
  paymentCurrency: string;
  baseCurrency: string;
};

// The applied document's human-readable id comes from the embedded
// salesInvoice/purchaseInvoice/memo/reimbursement relation
// (getInvoiceSettlements); fall back to the raw FK id if the relation didn't
// resolve.
function invoiceLabel(a: PaymentApplication) {
  const rec = a as unknown as {
    salesInvoice?:
      | { invoiceId?: string | null }
      | { invoiceId?: string | null }[]
      | null;
    purchaseInvoice?:
      | { invoiceId?: string | null }
      | { invoiceId?: string | null }[]
      | null;
    targetSalesInvoiceId?: string | null;
    targetPurchaseInvoiceId?: string | null;
    targetPaymentId?: string | null;
    targetPayment?:
      | { paymentId?: string | null }
      | { paymentId?: string | null }[]
      | null;
    targetMemoId?: string | null;
    targetMemo?:
      | { memoId?: string | null }
      | { memoId?: string | null }[]
      | null;
    targetReimbursementId?: string | null;
    targetReimbursement?:
      | { reimbursementId?: string | null }
      | { reimbursementId?: string | null }[]
      | null;
  };
  const pick = (x: typeof rec.salesInvoice) =>
    Array.isArray(x) ? x[0]?.invoiceId : x?.invoiceId;
  return (
    pick(rec.salesInvoice) ??
    pick(rec.purchaseInvoice) ??
    (Array.isArray(rec.targetMemo)
      ? rec.targetMemo[0]?.memoId
      : rec.targetMemo?.memoId) ??
    (Array.isArray(rec.targetReimbursement)
      ? rec.targetReimbursement[0]?.reimbursementId
      : rec.targetReimbursement?.reimbursementId) ??
    (Array.isArray(rec.targetPayment)
      ? rec.targetPayment[0]?.paymentId
      : rec.targetPayment?.paymentId) ??
    rec.targetPaymentId ??
    rec.targetSalesInvoiceId ??
    rec.targetPurchaseInvoiceId ??
    rec.targetMemoId ??
    rec.targetReimbursementId
  );
}

const PaymentApplications = ({
  isRefund = false,
  isDepositRefund = false,
  isDeposit = false,
  isReimbursement = false,
  applications: splits,
  paymentCurrency,
  baseCurrency,
  paymentTotal
}: PaymentApplicationsProps) => {
  const applications = aggregateApplications(splits);
  const rateFormatter = useNumberFormatter(SCALE_FORMAT);

  const total = (
    field: "appliedAmount" | "discountAmount" | "writeOffAmount"
  ) => round(applications.reduce((sum, a) => sum + Number(a[field]), 0));
  const unapplied = unappliedPaymentCash(paymentTotal, splits);

  // Discount and write-off only exist on a trade invoice settlement.
  const hasAdjustments = !isRefund && !isReimbursement;
  // The rate and FX columns say nothing when every amount is in the base
  // currency at rate 1 — the common case — so they appear only when one isn't.
  const isForeign = paymentCurrency !== baseCurrency;
  const hasFx =
    !isDepositRefund &&
    (isForeign ||
      applications.some(
        (a) =>
          Number(a.targetExchangeRate) !== 1 ||
          a.sourceRates.some((rate) => rate !== 1) ||
          Number(a.fxGainLossAmount ?? 0) !== 0
      ));
  const columnCount = 3 + (hasAdjustments ? 2 : 0) + (hasFx ? 3 : 0);

  return (
    <Card className="w-full">
      <CardHeader>
        <CardTitle>
          <Trans>Payment Applications</Trans>
        </CardTitle>
      </CardHeader>
      <CardContent>
        <Table>
          <Thead>
            <Tr className="[&>th]:whitespace-nowrap">
              <Th>
                {isDepositRefund ? (
                  <Trans>Payment</Trans>
                ) : isReimbursement ? (
                  <Trans>Reimbursement</Trans>
                ) : isRefund ? (
                  <Trans>Memo</Trans>
                ) : (
                  <Trans>Invoice</Trans>
                )}
              </Th>
              <Th>
                <Trans>Date</Trans>
              </Th>
              <Th className="text-right">
                <Trans>Applied</Trans>
              </Th>
              {hasAdjustments && (
                <>
                  <Th className="text-right">
                    <Trans>Discount</Trans>
                  </Th>
                  <Th className="text-right">
                    <Trans>Write-off</Trans>
                  </Th>
                </>
              )}
              {hasFx && (
                <>
                  <Th className="text-right">
                    <Trans>Invoice Rate</Trans>
                  </Th>
                  <Th className="text-right">
                    <Trans>Payment Rate</Trans>
                  </Th>
                  <Th className="text-right">
                    <Trans>FX Gain/Loss</Trans>
                  </Th>
                </>
              )}
            </Tr>
          </Thead>
          <Tbody>
            {applications.length === 0 ? (
              <Tr>
                <Td
                  colSpan={columnCount}
                  className="text-center text-muted-foreground"
                >
                  {isDepositRefund ? (
                    <Trans>
                      Posting refunds the advances held for this document.
                    </Trans>
                  ) : isDeposit ? (
                    <Trans>
                      Unapplied cash is held as an advance for this document.
                    </Trans>
                  ) : (
                    <Trans>No applications. Payment will be on-account.</Trans>
                  )}
                </Td>
              </Tr>
            ) : (
              applications.map((a) => (
                <Tr key={a.id} className="[&>td]:whitespace-nowrap">
                  <Td>
                    {a.targetSalesInvoiceId ? (
                      <Hyperlink
                        to={path.to.salesInvoice(a.targetSalesInvoiceId)}
                      >
                        {invoiceLabel(a)}
                      </Hyperlink>
                    ) : a.targetPurchaseInvoiceId ? (
                      <Hyperlink
                        to={path.to.purchaseInvoice(a.targetPurchaseInvoiceId)}
                      >
                        {invoiceLabel(a)}
                      </Hyperlink>
                    ) : a.targetMemoId ? (
                      <Hyperlink to={path.to.memo(a.targetMemoId)}>
                        {invoiceLabel(a)}
                      </Hyperlink>
                    ) : a.targetPaymentId ? (
                      <Hyperlink to={path.to.payment(a.targetPaymentId)}>
                        {invoiceLabel(a)}
                      </Hyperlink>
                    ) : a.targetReimbursementId ? (
                      <Hyperlink
                        to={path.to.reimbursement(a.targetReimbursementId)}
                      >
                        {invoiceLabel(a)}
                      </Hyperlink>
                    ) : (
                      invoiceLabel(a)
                    )}
                  </Td>
                  <Td>
                    <DateTime value={a.appliedDate} variant="date" />
                  </Td>
                  <Td className="text-right tabular-nums">
                    <Money
                      value={Number(a.appliedAmount)}
                      currency={baseCurrency}
                    />
                    {isForeign && (
                      <div className="text-xs text-muted-foreground">
                        <Money
                          value={Number(a.sourceAmount ?? 0)}
                          currency={paymentCurrency}
                        />
                      </div>
                    )}
                  </Td>
                  {hasAdjustments && (
                    <>
                      <Td className="text-right tabular-nums">
                        <Money
                          value={Number(a.discountAmount)}
                          currency={baseCurrency}
                        />
                      </Td>
                      <Td className="text-right tabular-nums">
                        <Money
                          value={Number(a.writeOffAmount)}
                          currency={baseCurrency}
                        />
                      </Td>
                    </>
                  )}
                  {hasFx && (
                    <>
                      <Td className="text-right tabular-nums">
                        {rateFormatter.format(Number(a.targetExchangeRate))}
                      </Td>
                      <Td className="text-right tabular-nums">
                        {a.sourceRates
                          .map((rate) => rateFormatter.format(rate))
                          .join(" / ")}
                      </Td>
                      <Td className="text-right tabular-nums">
                        <Money
                          value={Number(a.fxGainLossAmount ?? 0)}
                          currency={baseCurrency}
                        />
                      </Td>
                    </>
                  )}
                </Tr>
              ))
            )}
          </Tbody>
          {applications.length > 0 && (
            <Tfoot>
              <Tr className="[&>td]:whitespace-nowrap">
                <Td className="font-semibold">
                  <Trans>Total</Trans>
                </Td>
                <Td />
                <Td className="text-right tabular-nums font-semibold">
                  <Money
                    value={total("appliedAmount")}
                    currency={baseCurrency}
                  />
                </Td>
                {hasAdjustments && (
                  <>
                    <Td className="text-right tabular-nums font-semibold">
                      <Money
                        value={total("discountAmount")}
                        currency={baseCurrency}
                      />
                    </Td>
                    <Td className="text-right tabular-nums font-semibold">
                      <Money
                        value={total("writeOffAmount")}
                        currency={baseCurrency}
                      />
                    </Td>
                  </>
                )}
                {hasFx && <Td colSpan={3} />}
              </Tr>
              <Tr className="[&>td]:whitespace-nowrap">
                <Td className="text-muted-foreground">
                  <Trans>Unapplied</Trans>
                </Td>
                <Td />
                <Td className="text-right tabular-nums">
                  <Money value={unapplied} currency={paymentCurrency} />
                </Td>
                {columnCount > 3 && <Td colSpan={columnCount - 3} />}
              </Tr>
            </Tfoot>
          )}
        </Table>
      </CardContent>
    </Card>
  );
};

export default PaymentApplications;
