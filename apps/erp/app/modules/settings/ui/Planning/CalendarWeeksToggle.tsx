// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Trans, useLingui } from "@lingui/react/macro";
import { SettingSwitchRow } from "./SettingSwitchRow";

// How the planning grids and demand forecasts head their weekly columns.

export function CalendarWeeksToggle({
  useCalendarWeeks
}: {
  useCalendarWeeks: boolean;
}) {
  const { t } = useLingui();
  return (
    <SettingSwitchRow
      description={
        <Trans>
          Weekly columns in Material Planning, Production Planning and Demand
          Forecasts show the week of the year, like Week 44. When off, they
          count from today: Present Week, Week 2.
        </Trans>
      }
      label={t`Number weeks by calendar week`}
      field="useCalendarWeeks"
      intent="setCalendarWeeks"
      value={useCalendarWeeks}
      onSaved={t`Weeks are numbered by calendar week`}
      offSaved={t`Weeks are numbered from the present week`}
    />
  );
}
