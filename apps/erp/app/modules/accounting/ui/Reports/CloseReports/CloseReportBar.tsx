// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { HStack, Status } from "@carbon/react";
import { Trans } from "@lingui/react/macro";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { PeriodSelector } from "~/components";
import { DetailsTopbar } from "~/components/Layout";
import type {
  CloseReportKey,
  closeReportTabs
} from "~/modules/accounting/accounting.models";
import type { CloseReportLink, CloseReportTarget } from "./closeReportLinks";

type Tab<K extends CloseReportKey> = (typeof closeReportTabs)[K][number];

type CloseReportBarProps<K extends CloseReportKey> = {
  tabs: { key: Tab<K>; name: string }[];
  tab: Tab<K>;
  linkTo: CloseReportLink<K>;
  fiscalStartMonth: number;
  children?: ReactNode;
};

/** The tabs of a close report, its period and how it ties. */
function CloseReportBar<K extends CloseReportKey>({
  tabs,
  tab,
  linkTo,
  fiscalStartMonth,
  children
}: CloseReportBarProps<K>) {
  return (
    <div className="flex w-full shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-card px-4 py-2 max-md:px-0 max-md:py-1.5">
      <DetailsTopbar
        links={tabs.map(({ key, name }) => ({
          name,
          to: linkTo({ tab: key } as CloseReportTarget<K>),
          isActive: () => key === tab
        }))}
      />
      <HStack className="flex-wrap max-md:w-full max-md:px-4">
        {children}
        <PeriodSelector fiscalStartMonth={fiscalStartMonth} />
      </HStack>
    </div>
  );
}

/** Whether the report agrees with the ledger. Nothing before accounting is
 *  set up: there is no ledger to agree with. */
export function TieOutStatus({
  ties,
  to
}: {
  ties: boolean | "unavailable" | null;
  to: string;
}) {
  if (ties === null) return null;
  return (
    <Link to={to}>
      {ties === "unavailable" ? (
        <Status color="orange">
          <Trans>Tie-Out unavailable</Trans>
        </Status>
      ) : ties ? (
        <Status color="green">
          <Trans>Ties to Trial Balance</Trans>
        </Status>
      ) : (
        <Status color="red">
          <Trans>Does not tie</Trans>
        </Status>
      )}
    </Link>
  );
}

export default CloseReportBar;
