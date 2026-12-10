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
      ariaLabel={t`Number weeks by calendar week`}
      field="useCalendarWeeks"
      intent="setCalendarWeeks"
      value={useCalendarWeeks}
      on={{
        label: <Trans>Number weeks by calendar week</Trans>,
        detail: (
          <Trans>
            Each week is headed with its ISO 8601 week of the year: Week 44,
            Week 45, Week 46.
          </Trans>
        ),
        saved: t`Weeks are numbered by calendar week`
      }}
      off={{
        label: <Trans>Number weeks from the present week</Trans>,
        detail: (
          <Trans>
            Weeks are counted from today: Present Week, Week 2, Week 3.
          </Trans>
        ),
        saved: t`Weeks are numbered from the present week`
      }}
    />
  );
}
