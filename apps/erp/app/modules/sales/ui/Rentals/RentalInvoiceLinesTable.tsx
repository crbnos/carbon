// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Table, Tbody, Td, Tfoot, Th, Thead, Tr } from "@carbon/react";
import { formatPercent } from "@carbon/utils/format";
import type { RentalInvoiceLineValues } from "@carbon/utils/rental-invoice-plan";
import { Trans } from "@lingui/react/macro";
import { useLocale } from "@react-aria/i18n";
import Money from "~/components/Money";
import { useBaseCurrency } from "~/hooks";

type RentalInvoiceLinesTableProps = {
  lines: RentalInvoiceLineValues[];
  subtotal: number;
  totalTax: number;
  totalAmount: number;
  currencyCode: string | null;
};

/** A rental invoice before it is saved: its lines, then Subtotal, Tax and
 *  Total. Shared by the Next Invoice card and the Invoice dialog. */
const RentalInvoiceLinesTable = ({
  lines,
  subtotal,
  totalTax,
  totalAmount,
  currencyCode
}: RentalInvoiceLinesTableProps) => {
  const baseCurrency = useBaseCurrency();
  const { locale } = useLocale();

  return (
    <Table>
      <Thead>
        <Tr>
          <Th>
            <Trans>Description</Trans>
          </Th>
          <Th className="text-right">
            <Trans>Tax</Trans>
          </Th>
          <Th className="text-right">
            <Trans>Amount</Trans>
          </Th>
        </Tr>
      </Thead>
      <Tbody>
        {lines.map((line) => (
          <Tr key={line.rentalBillingPeriodId ?? line.rentalAgreementChargeId}>
            <Td>{line.description}</Td>
            <Td className="text-right tabular-nums">
              {formatPercent(line.taxPercent, locale)}
            </Td>
            <Td className="text-right">
              <Money
                value={line.unitPrice}
                currency={currencyCode ?? baseCurrency}
              />
            </Td>
          </Tr>
        ))}
      </Tbody>
      <Tfoot>
        <Tr>
          <Td colSpan={2}>
            <Trans>Subtotal</Trans>
          </Td>
          <Td className="text-right">
            <Money value={subtotal} currency={currencyCode ?? baseCurrency} />
          </Td>
        </Tr>
        <Tr>
          <Td colSpan={2}>
            <Trans>Tax</Trans>
          </Td>
          <Td className="text-right">
            <Money value={totalTax} currency={currencyCode ?? baseCurrency} />
          </Td>
        </Tr>
        <Tr>
          <Td colSpan={2} className="font-medium">
            <Trans>Total</Trans>
          </Td>
          <Td className="text-right font-medium">
            <Money
              value={totalAmount}
              currency={currencyCode ?? baseCurrency}
            />
          </Td>
        </Tr>
      </Tfoot>
    </Table>
  );
};

export default RentalInvoiceLinesTable;
