// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Card, CardContent, cn, Table, Tbody, Td, Tr } from "@carbon/react";
import { useLingui } from "@lingui/react/macro";
import { useBaseCurrency } from "~/hooks";
import { type WipRollForward, wipMovements } from "../../../accounting.utils";
import AmountLink from "./AmountLink";
import type { CloseReportLink } from "./closeReportLinks";
import { useWipMovementLabels } from "./useWipMovementLabels";

type ProductionSummaryProps = WipRollForward & {
  linkTo: CloseReportLink<"production">;
};

/** Opening WIP, what moved it and closing WIP, each opening its rows. */
const ProductionSummary = ({
  opening,
  movements,
  closing,
  linkTo
}: ProductionSummaryProps) => {
  const { t } = useLingui();
  const currency = useBaseCurrency();
  const movementLabels = useWipMovementLabels();

  const rows = [
    {
      key: "opening",
      label: t`Opening WIP`,
      value: opening,
      to: linkTo({ tab: "jobs", sorts: ["openingWip:desc"] }),
      isBalance: true
    },
    ...wipMovements.map((movement) => ({
      key: movement,
      label: movementLabels[movement],
      value: movements[movement],
      to: linkTo({ tab: "lines", filters: [`movement:eq:${movement}`] }),
      isBalance: false
    })),
    {
      key: "closing",
      label: t`Closing WIP`,
      value: closing,
      to: linkTo({ tab: "jobs", sorts: ["closingWip:desc"] }),
      isBalance: true
    }
  ];

  return (
    <div className="h-full w-full overflow-y-auto">
      <div className="mx-auto w-full max-w-3xl p-4">
        <Card>
          <CardContent className="pt-4">
            <Table>
              <Tbody>
                {rows.map(({ key, label, value, to, isBalance }) => (
                  <Tr
                    key={key}
                    className={cn(
                      isBalance && "font-medium",
                      key === "closing" && "border-t border-border"
                    )}
                  >
                    <Td className={cn(!isBalance && "pl-12")}>{label}</Td>
                    <Td className="text-right">
                      <AmountLink value={value} currency={currency} to={to} />
                    </Td>
                  </Tr>
                ))}
              </Tbody>
            </Table>
          </CardContent>
        </Card>
      </div>
    </div>
  );
};

export default ProductionSummary;
