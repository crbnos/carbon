// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Trans, useLingui } from "@lingui/react/macro";
import type { ProductionTieOut } from "~/modules/accounting/accounting.utils";
import type { CloseReportLink } from "./closeReportLinks";
import ReportNotice from "./ReportNotice";
import { TieOutAccounts, TieOutFigures, TieOutPanel } from "./TieOut";

type ProductionTieOutPanelProps = {
  tieOut: ProductionTieOut | "unavailable" | null;
  /** The days the ledger has job cost for. */
  period: { startDate: string; endDate: string };
  linkTo: CloseReportLink<"production">;
};

const ProductionTieOutPanel = ({
  tieOut,
  period,
  linkTo
}: ProductionTieOutPanelProps) => {
  const { t } = useLingui();

  // Before accounting is set up the page says when job cost starts.
  if (tieOut === null) return null;
  if (tieOut === "unavailable") {
    return (
      <TieOutPanel>
        <ReportNotice variant="warning">
          <Trans>The ledger could not be read. Reload to try again.</Trans>
        </ReportNotice>
      </TieOutPanel>
    );
  }

  return (
    <TieOutPanel>
      <TieOutFigures
        title={t`Work in Progress`}
        label={t`Balance`}
        rows={[
          {
            key: "opening",
            name: t`Opening WIP`,
            to: linkTo({ tab: "jobs", sorts: ["openingWip:desc"] }),
            ...tieOut.openingWip
          },
          {
            key: "closing",
            name: t`Closing WIP`,
            to: linkTo({ tab: "jobs", sorts: ["closingWip:desc"] }),
            ...tieOut.closingWip
          }
        ]}
      />
      <TieOutAccounts
        title={t`Labor and Overhead Absorption`}
        reportLabel={t`Charged to WIP`}
        accounts={tieOut.absorption}
        period={period}
      />
      {tieOut.stock.length > 0 && (
        <TieOutFigures
          title={t`Material Issued and Goods Received`}
          label={t`Account`}
          rows={tieOut.stock.map((line) => ({
            ...line,
            key: `${line.accountId}:${line.direction}`,
            to: linkTo({
              tab: "items",
              filters: [`accountId:eq:${line.accountId}`]
            }),
            name: (
              <>
                <span className="tabular-nums text-muted-foreground">
                  {line.number}
                </span>{" "}
                {line.name}{" "}
                <span className="text-muted-foreground">
                  {line.direction === "Consumed" ? t`Consumed` : t`Produced`}
                </span>
              </>
            )
          }))}
        />
      )}
    </TieOutPanel>
  );
};

export default ProductionTieOutPanel;
