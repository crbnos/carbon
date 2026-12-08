// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  Badge,
  Card,
  CardContent,
  CardDescription,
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
import { Trans } from "@lingui/react/macro";
import { Link } from "react-router";
import { DateTime, Empty } from "~/components";
import { Enumerable } from "~/components/Enumerable";
import Money from "~/components/Money";
import { useBaseCurrency } from "~/hooks";
import type { InvoiceSettlementForInvoice } from "~/modules/invoicing/invoicing.service";
import { path } from "~/utils/path";

type InvoiceSettlementsPanelProps = {
  rows: InvoiceSettlementForInvoice[];
};

// Everything applied to the invoice — cash payments AND credit/debit memos —
// in one list. (Export name kept as InvoicePaymentsPanel for its callers.)
const InvoicePaymentsPanel = ({ rows }: InvoiceSettlementsPanelProps) => {
  // FX gain/loss is recorded in base currency.
  const baseCurrency = useBaseCurrency();
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <Trans>Payments</Trans>
        </CardTitle>
        <CardDescription>
          <Trans>
            Payments and credits applied to this invoice. A pending row is from
            a Draft payment and pays nothing until it is posted. Applied amounts
            and FX are in company base currency. Click a row to open the source
            document.
          </Trans>
        </CardDescription>
      </CardHeader>
      <CardContent>
        {rows.length === 0 ? (
          <Empty />
        ) : (
          <Table>
            <Thead>
              <Tr>
                <Th>
                  <Trans>Date</Trans>
                </Th>
                <Th>
                  <Trans>Type</Trans>
                </Th>
                <Th>
                  <Trans>Source</Trans>
                </Th>
                <Th className="text-right">
                  <Trans>Applied</Trans>
                </Th>
                <Th className="text-right">
                  <Trans>Discount</Trans>
                </Th>
                <Th className="text-right">
                  <Trans>Write-Off</Trans>
                </Th>
                <Th className="text-right">
                  <Trans>FX G/L</Trans>
                </Th>
              </Tr>
            </Thead>
            <Tbody>
              {rows.map((r) => (
                <Tr
                  key={r.id}
                  className={r.pending ? "text-muted-foreground" : undefined}
                >
                  <Td>
                    {/* A pending row applies on the payment's own date. */}
                    <DateTime
                      value={(r.pending && r.source.date) || r.appliedDate}
                      variant="date"
                    />
                  </Td>
                  <Td>
                    <HStack spacing={1}>
                      <Enumerable
                        value={
                          r.source.type === "payment"
                            ? "Payment"
                            : r.source.direction
                        }
                      />
                      {r.pending && (
                        <Badge variant="yellow">
                          <Trans>Pending payment, not posted</Trans>
                        </Badge>
                      )}
                    </HStack>
                  </Td>
                  <Td>
                    <Link
                      to={
                        r.source.type === "payment"
                          ? path.to.payment(r.source.id)
                          : path.to.memo(r.source.id)
                      }
                      className="text-primary hover:underline"
                    >
                      {r.source.readableId}
                    </Link>
                  </Td>
                  <Td className="text-right tabular-nums">
                    <Money
                      value={Number(r.appliedAmount)}
                      currency={baseCurrency}
                    />
                    <DocumentPrincipal row={r} />
                  </Td>
                  <Td className="text-right tabular-nums">
                    <Money
                      value={Number(r.discountAmount)}
                      currency={baseCurrency}
                    />
                  </Td>
                  <Td className="text-right tabular-nums">
                    <Money
                      value={Number(r.writeOffAmount)}
                      currency={baseCurrency}
                    />
                  </Td>
                  <Td className="text-right tabular-nums">
                    <Money
                      value={Number(r.fxGainLossAmount ?? 0)}
                      currency={baseCurrency}
                    />
                  </Td>
                </Tr>
              ))}
            </Tbody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
};

function DocumentPrincipal({ row }: { row: InvoiceSettlementForInvoice }) {
  return row.sourceAmount == null ? null : (
    <div className="text-xs text-muted-foreground">
      <Money value={row.sourceAmount} currency={row.source.currencyCode} />
    </div>
  );
}

export default InvoicePaymentsPanel;
