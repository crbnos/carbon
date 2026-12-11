// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  Badge,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  HStack,
  Table,
  Tbody,
  Td,
  Th,
  Thead,
  Tr
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { DateTime, Hyperlink } from "~/components";
import Money from "~/components/Money";
import { useBaseCurrency } from "~/hooks";
import { salesInvoiceState } from "~/modules/invoicing/invoicing.utils";
import SalesInvoiceStateBadge from "~/modules/invoicing/ui/SalesInvoice/SalesInvoiceStateBadge";
import { path } from "~/utils/path";
import RentalStatus from "./RentalStatus";
import type {
  RentalAgreement,
  RentalBillingPeriod,
  RentalInvoiceLinks
} from "./types";

type RentalBillingPeriodsProps = {
  rentalAgreement: RentalAgreement;
  periods: RentalBillingPeriod[];
  invoiceLinks: RentalInvoiceLinks;
};

const RentalBillingPeriods = ({
  rentalAgreement,
  periods,
  invoiceLinks
}: RentalBillingPeriodsProps) => {
  const baseCurrency = useBaseCurrency();
  const { t } = useLingui();

  const tierLabel = (unit: RentalBillingPeriod["rateUnitApplied"]) => {
    switch (unit) {
      case "Day":
        return t`Day`;
      case "Week":
        return t`Week`;
      case "Month":
        return t`Month`;
      default:
        return "—";
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <Trans>Billing Periods</Trans>
        </CardTitle>
      </CardHeader>
      <CardContent>
        {periods.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {rentalAgreement.status === "Draft" ? (
              <Trans>
                Billing periods are cut when the agreement is activated.
              </Trans>
            ) : (
              <Trans>No billing periods.</Trans>
            )}
          </p>
        ) : (
          <Table>
            <Thead>
              <Tr>
                <Th>
                  <Trans>Unit</Trans>
                </Th>
                <Th>
                  <Trans>Period</Trans>
                </Th>
                <Th className="text-right">
                  <Trans>Days</Trans>
                </Th>
                <Th>
                  <Trans>Tier</Trans>
                </Th>
                <Th className="text-right">
                  <Trans>Amount</Trans>
                </Th>
                <Th>
                  <Trans>Due</Trans>
                </Th>
                <Th>
                  <Trans>Status</Trans>
                </Th>
                <Th>
                  <Trans>Billed On</Trans>
                </Th>
              </Tr>
            </Thead>
            <Tbody>
              {periods.map((period) => {
                const invoice = period.salesInvoiceLineId
                  ? invoiceLinks[period.salesInvoiceLineId]
                  : undefined;
                const invoiceState = invoice
                  ? salesInvoiceState(invoice)
                  : null;
                return (
                  <Tr key={period.id}>
                    <Td>
                      {period.rentalAgreementLine?.fixedAsset?.fixedAssetId ??
                        "—"}
                    </Td>
                    <Td>
                      <span className="whitespace-nowrap">
                        <DateTime value={period.periodStart} variant="date" /> –{" "}
                        <DateTime value={period.periodEnd} variant="date" />
                      </span>
                      {period.isAdjustment && (
                        <Badge variant="orange" className="ml-2">
                          <Trans>Adjustment</Trans>
                        </Badge>
                      )}
                    </Td>
                    <Td className="text-right tabular-nums">{period.days}</Td>
                    <Td>{tierLabel(period.rateUnitApplied)}</Td>
                    <Td className="text-right">
                      <Money
                        value={period.amount}
                        currency={rentalAgreement.currencyCode ?? baseCurrency}
                      />
                    </Td>
                    <Td>
                      <DateTime value={period.dueOn} variant="date" />
                    </Td>
                    <Td>
                      <RentalStatus status={period.status} />
                    </Td>
                    <Td>
                      {invoice && invoiceState ? (
                        <HStack spacing={2}>
                          <Hyperlink
                            to={path.to.salesInvoiceDetails(invoice.id)}
                          >
                            {invoice.invoiceId ?? t`Invoice`}
                          </Hyperlink>
                          <SalesInvoiceStateBadge
                            state={invoiceState}
                            tooltip={
                              invoiceState === "Needs Review"
                                ? invoice.automationHoldReason
                                : invoiceState === "Not sent"
                                  ? invoice.sendError
                                  : null
                            }
                          />
                        </HStack>
                      ) : period.memo ? (
                        // An early return is credited on a credit memo.
                        <HStack spacing={2}>
                          <Hyperlink to={path.to.memo(period.memo.id)}>
                            {period.memo.memoId}
                          </Hyperlink>
                          {period.memo.status === "Draft" && (
                            <Badge variant="orange">
                              <Trans>Needs Review</Trans>
                            </Badge>
                          )}
                        </HStack>
                      ) : (
                        "—"
                      )}
                    </Td>
                  </Tr>
                );
              })}
            </Tbody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
};

export default RentalBillingPeriods;
