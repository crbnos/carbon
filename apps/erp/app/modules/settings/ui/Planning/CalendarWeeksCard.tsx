// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Trans, useLingui } from "@lingui/react/macro";
import { SettingSwitchCard } from "./SettingSwitchCard";

// How the planning grids and demand forecasts head their weekly columns.

export function CalendarWeeksCard({
  useCalendarWeeks
}: {
  useCalendarWeeks: boolean;
}) {
  const { t } = useLingui();
  return (
    <SettingSwitchCard
      title={<Trans>Calendar Weeks</Trans>}
      description={
        <Trans>
          How the weekly columns of Material Planning, Production Planning and
          Demand Forecasts are numbered.
        </Trans>
      }
      label={t`Number weeks by calendar week`}
      help={t`When on, each week shows its week of the year: Week 44, Week 45. When off, weeks count from today: Present Week, Week 2.`}
      field="useCalendarWeeks"
      intent="setCalendarWeeks"
      value={useCalendarWeeks}
      onSaved={t`Weeks are numbered by calendar week`}
      offSaved={t`Weeks are numbered from the present week`}
    />
  );
}
