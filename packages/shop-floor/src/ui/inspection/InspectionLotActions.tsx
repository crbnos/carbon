// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Button, cn } from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import type { ButtonHTMLAttributes, ReactNode, Ref } from "react";
import {
  LuCheck,
  LuCheckCheck,
  LuContrast,
  LuEllipsisVertical,
  LuScan,
  LuX
} from "react-icons/lu";
import {
  completeButtonClass,
  ScreenBottomBar,
  ScreenHeaderAction
} from "../ScreenHeader";

/** A lot verdict the operator can press, and whether it is open to them now. */
export type InspectionLotAction = { onPress: () => void; disabled: boolean };

/**
 * Add Sample: absent when the lot cannot take another sample. `prompt` marks
 * it while the plan's samples are short.
 */
export type InspectionAddSample = { onPress: () => void; prompt: boolean };

/**
 * What the lot screen is for:
 *   - `operation`: a job operation's lot. Timers, Partial, the More sheet,
 *     and Complete passed as the one finishing action. Add Sample sits in the
 *     header from `op-lg` only; below it the host's More sheet has it.
 *   - `verdict`: a receipt or manual lot. No operation around it, so Accept
 *     is the finishing action and Add Sample stays in the bars.
 */
export type InspectionRunMode = "operation" | "verdict";

/**
 * The lot's actions at the right of the desktop header, the one filled
 * finishing action last: Complete passed for an `operation`, Accept for a
 * `verdict`.
 */
export function InspectionLotActions({
  mode,
  addSample,
  completePassed,
  reject,
  partial,
  accept,
  onMore
}: {
  mode: InspectionRunMode;
  addSample: InspectionAddSample | null;
  completePassed?: ReactNode;
  reject: InspectionLotAction;
  /** Absent until every unit has a verdict and both outcomes are there. */
  partial: InspectionLotAction | null;
  accept: InspectionLotAction;
  onMore?: () => void;
}) {
  const { t } = useLingui();
  const isOperation = mode === "operation";
  return (
    <>
      {addSample ? (
        <ScreenHeaderAction
          icon={<LuScan />}
          title={t`Add Sample`}
          aria-label={t`Add Sample`}
          onClick={addSample.onPress}
          className={cn(
            isOperation && "hidden op-lg:inline-flex",
            addSample.prompt && "text-primary"
          )}
        >
          <span className="hidden op-lg:inline">
            <Trans>Add Sample</Trans>
          </span>
        </ScreenHeaderAction>
      ) : null}
      <ScreenHeaderAction
        tone="danger"
        title={t`Reject`}
        aria-label={t`Reject`}
        icon={<LuX />}
        onClick={reject.onPress}
        disabled={reject.disabled}
      >
        <span className="hidden op-lg:inline">
          <Trans>Reject</Trans>
        </span>
      </ScreenHeaderAction>
      {partial ? (
        <ScreenHeaderAction
          tone="warning"
          title={t`Partial`}
          aria-label={t`Partial`}
          icon={<LuContrast />}
          onClick={partial.onPress}
          disabled={partial.disabled}
        >
          <span className="hidden op-lg:inline">
            <Trans>Partial</Trans>
          </span>
        </ScreenHeaderAction>
      ) : null}
      <ScreenHeaderAction
        tone={isOperation ? "success" : "complete"}
        title={t`Accept`}
        aria-label={t`Accept`}
        icon={<LuCheck />}
        onClick={accept.onPress}
        disabled={accept.disabled}
      >
        <span className="hidden op-lg:inline">
          <Trans>Accept</Trans>
        </span>
      </ScreenHeaderAction>
      {onMore ? (
        <ScreenHeaderAction
          aria-label={t`More actions`}
          icon={<LuEllipsisVertical />}
          onClick={onMore}
        />
      ) : null}
      {completePassed}
    </>
  );
}

/**
 * Below `op-md`: the lot's verdicts as labelled 48px buttons in thumb reach,
 * Complete passed on a row of its own above them.
 */
export function InspectionLotBottomBar({
  barRef,
  completePassed,
  reject,
  partial,
  accept
}: {
  barRef?: Ref<HTMLDivElement>;
  /** `CompletePassedButton` with `variant="bar"`, when it shows. */
  completePassed?: ReactNode;
  reject: InspectionLotAction;
  partial: InspectionLotAction | null;
  accept: InspectionLotAction;
}) {
  return (
    <ScreenBottomBar barRef={barRef} className="flex-wrap">
      {/* Its label carries a count, so it takes a row of its own. */}
      {completePassed ? (
        <div style={{ flexBasis: "100%" }} className="[&>*]:w-full">
          {completePassed}
        </div>
      ) : null}
      <Button
        size="lg"
        variant="secondary"
        leftIcon={<LuX />}
        isDisabled={reject.disabled}
        onClick={reject.onPress}
        className="text-red-600 dark:text-red-400"
      >
        <span className="truncate">
          <Trans>Reject</Trans>
        </span>
      </Button>
      {partial ? (
        <Button
          size="lg"
          variant="secondary"
          leftIcon={<LuContrast />}
          onClick={partial.onPress}
          isDisabled={partial.disabled}
          className="text-amber-600 dark:text-amber-400"
        >
          <span className="truncate">
            <Trans>Partial</Trans>
          </span>
        </Button>
      ) : null}
      <Button
        size="lg"
        leftIcon={<LuCheck />}
        isDisabled={accept.disabled}
        onClick={accept.onPress}
      >
        <span className="truncate">
          <Trans>Accept</Trans>
        </span>
      </Button>
    </ScreenBottomBar>
  );
}

/**
 * Progressive completion of what has passed so far, while the lot stays
 * open. The host wraps it in the form that posts it; `type` and `onClick`
 * reach the button.
 */
export function CompletePassedButton({
  count,
  accepted,
  busy,
  variant = "header",
  type = "submit",
  onClick
}: {
  count: number;
  /** The lot is already accepted: the label drops "passed". */
  accepted: boolean;
  busy: boolean;
  variant?: "header" | "bar";
  type?: ButtonHTMLAttributes<HTMLButtonElement>["type"];
  onClick?: () => void;
}) {
  const { t } = useLingui();
  const label = accepted
    ? `${t`Complete`} (${count})`
    : t`Complete (${count} passed)`;

  if (variant === "bar") {
    return (
      <Button
        type={type}
        size="lg"
        isDisabled={busy}
        leftIcon={<LuCheckCheck />}
        onClick={onClick}
        // The phone bar's filled green finishing button.
        className={cn("h-12 w-full", completeButtonClass)}
      >
        <span className="truncate">{label}</span>
      </Button>
    );
  }

  return (
    <ScreenHeaderAction
      type={type}
      tone="complete"
      disabled={busy}
      aria-label={label}
      title={label}
      icon={<LuCheckCheck />}
      onClick={onClick}
    >
      {/* The full label where the header has room; else the verb and the
          count, never the count alone. */}
      <span className="hidden tabular-nums op-xl:inline">{label}</span>
      <span className="flex items-center gap-1.5 op-xl:hidden">
        <Trans>Complete</Trans>
        <span className="rounded-full bg-white/20 px-1.5 text-xs tabular-nums">
          {count}
        </span>
      </span>
    </ScreenHeaderAction>
  );
}
