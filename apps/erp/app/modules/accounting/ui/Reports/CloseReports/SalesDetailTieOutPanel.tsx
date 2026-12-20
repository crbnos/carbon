// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Trans, useLingui } from "@lingui/react/macro";
import { DateTime, Hyperlink } from "~/components";
import type { SalesDetailTieOut } from "~/modules/accounting/accounting.utils";
import { path } from "~/utils/path";
import ReportNotice from "./ReportNotice";
import { TieOutAccounts, TieOutFigures, TieOutPanel } from "./TieOut";

type SalesDetailTieOutPanelProps = {
  tieOut: SalesDetailTieOut | "unavailable" | null;
  startDate: string;
};

const SalesDetailTieOutPanel = ({
  tieOut,
  startDate
}: SalesDetailTieOutPanelProps) => {
  const { t } = useLingui();

  if (tieOut === null) {
    return (
      <TieOutPanel>
        <ReportNotice variant="info">
          <Trans>Nothing to tie to before accounting is set up</Trans>
        </ReportNotice>
      </TieOutPanel>
    );
  }
  if (tieOut === "unavailable") {
    return (
      <TieOutPanel>
        <ReportNotice variant="warning">
          <Trans>The ledger could not be read. Reload to try again.</Trans>
        </ReportNotice>
      </TieOutPanel>
    );
  }

  const shownDocuments = tieOut.documents.length;
  const differingDocuments = tieOut.documentCount;

  return (
    <TieOutPanel>
      {tieOut.startDate > startDate && (
        <ReportNotice variant="info">
          <Trans>
            Checked from <DateTime value={tieOut.startDate} variant="date" />,
            when accounting starts
          </Trans>
        </ReportNotice>
      )}
      <TieOutFigures
        title={t`Report to Ledger`}
        label={t`Figure`}
        rows={[
          {
            key: "sales",
            name: t`Net Sales, Add-Ons and Freight`,
            ...tieOut.sales
          },
          { key: "tax", name: t`Tax`, ...tieOut.tax },
          {
            key: "receivable",
            name: t`Accounts Receivable`,
            ...tieOut.receivable
          }
        ]}
      />
      <TieOutAccounts
        title={t`Revenue Accounts`}
        reportLabel={t`Invoices and Memos`}
        accounts={tieOut.accounts}
        period={tieOut}
      />
      {shownDocuments > 0 && (
        <TieOutFigures
          title={
            shownDocuments < differingDocuments
              ? t`${shownDocuments} of ${differingDocuments} Documents That Differ`
              : t`Documents That Differ`
          }
          label={t`Document`}
          rows={tieOut.documents.map((document) => ({
            ...document,
            key: document.documentId,
            name: (
              <Hyperlink
                to={
                  document.documentType === "Invoice"
                    ? path.to.salesInvoiceDetails(document.documentId)
                    : path.to.memo(document.documentId)
                }
              >
                {document.documentNumber}
              </Hyperlink>
            )
          }))}
        />
      )}
    </TieOutPanel>
  );
};

export default SalesDetailTieOutPanel;
