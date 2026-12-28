// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  Button,
  cn,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Tooltip,
  TooltipContent,
  TooltipTrigger
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import type { MouseEvent, ReactNode } from "react";
import { LuPin } from "react-icons/lu";
import type { PlanningAction } from "~/modules/production/types";
import {
  type PlanningActionHandlers,
  PlanningActionTypeBadge
} from "./PlanningActionLines";
import { ActionSuggestion } from "./PlanningOrderGridParts";

// The parts of a suggested row that stand for its planned order: the pin of a
// Firm order, MRP's suggestion for it, and the Firm / Unfirm / Save button.

/** Keeps a click inside a grid cell from opening the cell's editor. */
const stopPropagation = (event: MouseEvent) => event.stopPropagation();

/**
 * A Firm order's quantity with its pin beside it: the row stays narrow enough
 * for the drawer.
 */
export function FirmQuantity({ children }: { children: ReactNode }) {
  const { t } = useLingui();
  return (
    <span className="flex items-center gap-1.5">
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            role="img"
            aria-label={t`Firm`}
            // focusable: the tooltip is the only explanation
            tabIndex={0}
            className="shrink-0 text-blue-500"
          >
            <LuPin className="size-3.5" aria-hidden />
          </span>
        </TooltipTrigger>
        <TooltipContent className="max-w-[320px] whitespace-normal">
          <Trans>
            Firm: MRP keeps this order's quantity and due date, and raises a
            suggestion when it disagrees.
          </Trans>
        </TooltipContent>
      </Tooltip>
      {children}
    </span>
  );
}

/**
 * MRP's suggestion for a held planned order (an Expedite of a Firm one), as a
 * compact chip that opens it to Apply or Dismiss. A dismissed one stays,
 * dimmed, so it can be reopened.
 */
export function SuggestionChip({
  action,
  suggestedQuantity,
  todayIso,
  handlers
}: {
  action: PlanningAction;
  /** In the row's units. */
  suggestedQuantity: number | null;
  todayIso: string;
  handlers: PlanningActionHandlers;
}) {
  const { t } = useLingui();
  const isDismissed = action.status === "Dismissed";
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={
            isDismissed ? t`Dismissed MRP suggestion` : t`MRP suggestion`
          }
          className={cn(
            "inline-flex shrink-0 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring",
            isDismissed && "opacity-40"
          )}
          onClick={stopPropagation}
        >
          <PlanningActionTypeBadge type={action.type} compact />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="w-auto max-w-[420px] p-3"
        onClick={stopPropagation}
      >
        <ActionSuggestion
          action={action}
          suggestedQuantity={suggestedQuantity}
          todayIso={todayIso}
          handlers={handlers}
        />
      </PopoverContent>
    </Popover>
  );
}

/**
 * Firm a Planned order with the row's numbers, give a Firm one back to MRP,
 * or, on a Firm order the planner edited, save the edit.
 */
export function FirmToggleButton({
  status,
  isEdited,
  isLoading,
  isDisabled,
  onToggle
}: {
  status: "Planned" | "Firm";
  /** A Firm row the planner edited: the button saves the edit. */
  isEdited: boolean;
  isLoading: boolean;
  isDisabled: boolean;
  onToggle: () => void;
}) {
  const { t } = useLingui();
  const isSave = status === "Firm" && isEdited;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          size="sm"
          variant="secondary"
          isLoading={isLoading}
          isDisabled={isDisabled}
          onClick={(event) => {
            stopPropagation(event);
            onToggle();
          }}
        >
          {isSave ? t`Save` : status === "Firm" ? t`Unfirm` : t`Firm`}
        </Button>
      </TooltipTrigger>
      <TooltipContent className="max-w-[320px] whitespace-normal">
        {isSave ? (
          <Trans>
            Save this quantity and due date on the firm order. MRP keeps them
            through every run.
          </Trans>
        ) : status === "Firm" ? (
          <Trans>
            Give this order back to MRP: the next run may change its quantity
            and dates.
          </Trans>
        ) : (
          <Trans>
            Keep this quantity and due date: MRP stops changing the order and
            raises a suggestion when it disagrees.
          </Trans>
        )}
      </TooltipContent>
    </Tooltip>
  );
}
