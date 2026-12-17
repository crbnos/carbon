// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { ChoiceSelect, HStack, Separator, Switch, VStack } from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { useCallback } from "react";
import { LuCircleOff, LuOctagonX, LuTriangleAlert } from "react-icons/lu";
import type { FetcherSubmitFunction } from "react-router";
import { Link } from "react-router";
import type { StepOrderPolicy } from "~/modules/settings/settings.models";
import { path } from "~/utils/path";

type ShopFloorSettingsProps = {
  requireNextJob: boolean;
  stepOrderPolicy: StepOrderPolicy;
  requirePauseReason: boolean;
  hasPauseReasons: boolean;
  disabled: boolean;
  submit: FetcherSubmitFunction;
};

/** The next-job, step-order and pause-reason rows of the Shop Floor card. */
export function ShopFloorSettings({
  requireNextJob,
  stepOrderPolicy,
  requirePauseReason,
  hasPauseReasons,
  disabled,
  submit
}: ShopFloorSettingsProps) {
  const { t } = useLingui();

  const handleRequireNextJobToggle = useCallback(
    (checked: boolean) => {
      submit(
        { intent: "requireNextJobToggle", enabled: String(checked) },
        { method: "POST" }
      );
    },
    [submit]
  );

  const handleStepOrderPolicyChange = useCallback(
    (value: StepOrderPolicy) => {
      submit(
        { intent: "stepOrderPolicy", stepOrderPolicy: value },
        { method: "POST" }
      );
    },
    [submit]
  );

  const handleRequirePauseReasonToggle = useCallback(
    (checked: boolean) => {
      submit(
        { intent: "requirePauseReasonToggle", enabled: String(checked) },
        { method: "POST" }
      );
    },
    [submit]
  );

  return (
    <>
      <Separator />

      <HStack className="justify-between items-center w-full">
        <VStack className="items-start" spacing={1}>
          <span className="font-medium">
            {requireNextJob ? (
              <Trans>Workers must take the next job</Trans>
            ) : (
              <Trans>Workers may pick any job</Trans>
            )}
          </span>
          <span className="text-sm text-muted-foreground">
            {requireNextJob ? (
              <Trans>
                Operators can start only their work center's next job on the
                schedule, or one they already started. Other jobs still open to
                read. People who can edit Priorities can pick any job.
              </Trans>
            ) : (
              <Trans>
                Operators can open and start any job on the schedule.
              </Trans>
            )}
          </span>
        </VStack>
        <Switch
          checked={requireNextJob}
          aria-label={t`Workers must take the next job`}
          onCheckedChange={handleRequireNextJobToggle}
          disabled={disabled}
        />
      </HStack>

      <Separator />

      <VStack className="items-start w-full" spacing={2}>
        <VStack className="items-start" spacing={1}>
          <span className="font-medium">
            <Trans>Step order</Trans>
          </span>
          <span className="text-sm text-muted-foreground">
            <Trans>
              What happens when an operator starts a step before the steps it
              depends on are done.
            </Trans>
          </span>
        </VStack>
        <ChoiceSelect<StepOrderPolicy>
          aria-label={t`Step order`}
          value={stepOrderPolicy}
          onChange={handleStepOrderPolicyChange}
          disabled={disabled}
          options={[
            {
              value: "Off",
              title: t`Any order`,
              description: t`Operators can start any step.`,
              icon: <LuCircleOff />
            },
            {
              value: "Warn",
              title: t`Warn`,
              description: t`Starting a step before the steps it depends on are done asks the operator to confirm.`,
              icon: <LuTriangleAlert />
            },
            {
              value: "Block",
              title: t`Block`,
              description: t`A step can start only when the steps it depends on are done or canceled.`,
              icon: <LuOctagonX />
            }
          ]}
        />
      </VStack>

      <Separator />

      <HStack className="justify-between items-center w-full">
        <VStack className="items-start" spacing={1}>
          <span className="font-medium">
            <Trans>Require a pause reason</Trans>
          </span>
          <span className="text-sm text-muted-foreground">
            <Trans>
              Operators choose a reason from Production → Pause Reasons when
              they pause a timer.
            </Trans>
          </span>
          {requirePauseReason && !hasPauseReasons && (
            <span className="text-sm text-muted-foreground">
              <Trans>
                Add{" "}
                <Link to={path.to.pauseReasons} className="underline">
                  pause reasons
                </Link>{" "}
                for this to take effect
              </Trans>
            </span>
          )}
        </VStack>
        <Switch
          checked={requirePauseReason}
          aria-label={t`Require a pause reason`}
          onCheckedChange={handleRequirePauseReasonToggle}
          disabled={disabled}
        />
      </HStack>
    </>
  );
}
