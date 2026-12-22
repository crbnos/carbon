// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { WeekStartDay } from "@carbon/database";
import { Permissions } from "@carbon/database/access";
import { ValidatedForm } from "@carbon/form";
import { useAction } from "@carbon/query";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  toast
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { Hidden, Select, Submit } from "~/components/Form";
import { usePermissions } from "~/hooks";
import {
  planningWeekStartDayValidator,
  weekStartDays
} from "~/modules/settings/settings.models";

// One settings card = one saved concern (archetype F): the day planning weeks
// start on, `companySettings.planningWeekStartDay`.

export function WeekStartDayCard({
  planningWeekStartDay
}: {
  planningWeekStartDay: WeekStartDay;
}) {
  const { t } = useLingui();
  const permissions = usePermissions();
  const fetcher = useAction({
    onSuccess: ({ data }) => {
      // `warning` is the operation's English text, for an API caller.
      if (data?.warning) {
        toast.warning(
          t`Planning week start updated, but MRP did not run. Recalculate on a planning page.`
        );
      } else toast.success(t`Planning week start updated`);
    }
  });

  const dayLabels: Record<WeekStartDay, string> = {
    Sunday: t`Sunday`,
    Monday: t`Monday`
  };

  return (
    <Card>
      <ValidatedForm
        method="post"
        validator={planningWeekStartDayValidator}
        defaultValues={{ planningWeekStartDay }}
        fetcher={fetcher}
      >
        <Hidden name="intent" value="setWeekStartDay" />
        <CardHeader>
          <CardTitle>
            <Trans>Planning Week</Trans>
          </CardTitle>
          <CardDescription>
            <Trans>
              The day the weeks of MRP, Material Planning, Production Planning,
              Demand Forecasts and planning purchase orders start on. Monday
              with calendar weeks gives ISO 8601 weeks.
            </Trans>
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="flex flex-col gap-8 max-w-[400px]">
            <Select
              name="planningWeekStartDay"
              label={t`Weeks start on`}
              helperText={t`Demand forecasts move to the new week that shares six of their seven days.`}
              options={weekStartDays.map((day) => ({
                value: day,
                label: dayLabels[day]
              }))}
            />
          </div>
        </CardContent>
        <CardFooter>
          <Submit
            isDisabled={
              fetcher.state !== "idle" ||
              !permissions.has(Permissions.Settings.Planning.Edit)
            }
          >
            <Trans>Save</Trans>
          </Submit>
        </CardFooter>
      </ValidatedForm>
    </Card>
  );
}
