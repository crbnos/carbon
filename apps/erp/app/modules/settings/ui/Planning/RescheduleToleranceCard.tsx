// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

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
import { Hidden, Number, Submit } from "~/components/Form";
import { rescheduleToleranceValidator } from "~/modules/settings/settings.models";

// One settings card = one saved concern (archetype F): rescheduling. The
// tolerance MRP applies before it raises an Expedite / Defer suggestion, and
// the pull-in limit past which it plans new supply instead of an Expedite.

export function RescheduleToleranceCard({
  rescheduleToleranceDays,
  reschedulePullInLimitDays
}: {
  rescheduleToleranceDays: number;
  /** Null is no limit. */
  reschedulePullInLimitDays: number | null;
}) {
  const { t } = useLingui();
  const fetcher = useAction({
    onSuccess: () => toast.success(t`Rescheduling updated`)
  });

  return (
    <Card>
      <ValidatedForm
        method="post"
        validator={rescheduleToleranceValidator}
        defaultValues={{
          days: rescheduleToleranceDays,
          pullInLimitDays: reschedulePullInLimitDays ?? undefined
        }}
        fetcher={fetcher}
      >
        <Hidden name="intent" value="setTolerance" />
        <CardHeader>
          <CardTitle>
            <Trans>Rescheduling</Trans>
          </CardTitle>
          <CardDescription>
            <Trans>
              When an existing order (a purchase order, a job or a firm planned
              order) arrives at the wrong time, MRP can suggest moving it
              instead of ordering again. These settings decide when it does.
            </Trans>
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="flex flex-col gap-8 max-w-[400px]">
            <Number
              name="days"
              label={t`Tolerance (days)`}
              termId="reschedule-tolerance"
              minValue={0}
              maxValue={365}
              helperText={t`For example, at 7: an order 4 days late gets no suggestion, and one 10 days late gets an Expedite.`}
            />
            <Number
              name="pullInLimitDays"
              label={t`Pull-in limit (days)`}
              termId="pull-in-limit"
              minValue={0}
              maxValue={365}
              helperText={t`For example, at 14: an order due 35 days after a need stays on its date, and MRP plans a new order for the need. Leave empty for no limit.`}
            />
          </div>
        </CardContent>
        <CardFooter>
          <Submit isDisabled={fetcher.state !== "idle"}>
            <Trans>Save</Trans>
          </Submit>
        </CardFooter>
      </ValidatedForm>
    </Card>
  );
}
