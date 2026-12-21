// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { ToggleGroup, ToggleGroupItem } from "@carbon/react";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { methodOperationOrders } from "~/modules/shared/shared.models";
import { useRowForm } from "./InspectorForm";
import { FieldRuleButton, useTakesRules } from "./InspectorRules";
import {
  useOperationSequence,
  useOperationSequenceActions
} from "./state/hooks";
import type { RowKey } from "./state/model";

const opList = (labels: readonly string[]) =>
  labels.map((label) => `Op ${label}`).join(", ");

/**
 * How an operation runs: after the operations before it, or alongside the
 * one before it. Operations that run alongside one another start together,
 * and the next operation waits for all of them (the scheduler's rule,
 * `buildOperationDependencies`). The first operation has no choice.
 */
export function SequenceControl({ operation }: { operation: RowKey }) {
  const { t } = useLingui();
  const { isDisabled, row } = useRowForm();
  const takesRules = useTakesRules(row);
  const sequence = useOperationSequence(operation);
  const { runAlongside, runAfter } = useOperationSequenceActions(operation);
  if (!sequence || sequence.isFirst || !sequence.previousLabel) return null;
  const alongside = sequence.order === "With Previous";
  const others = sequence.groupLabels.filter(
    (label) => label !== sequence.label
  );
  const waitsFor = sequence.groupPrevLabels;
  const together = opList(others);
  const before = opList(waitsFor);
  const previous = sequence.previousLabel;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
      <ToggleGroup
        type="single"
        variant="outline"
        size="sm"
        value={alongside ? "with" : "after"}
        disabled={isDisabled}
        aria-label={t`How this operation runs`}
        onValueChange={(value) => {
          if (value === "with") runAlongside?.();
          if (value === "after") runAfter();
        }}
        className="gap-0 rounded-md"
      >
        <ToggleGroupItem
          value="after"
          className="h-7 rounded-r-none px-2.5 text-xs"
        >
          <Trans>In sequence</Trans>
        </ToggleGroupItem>
        <ToggleGroupItem
          value="with"
          className="-ml-px h-7 rounded-l-none px-2.5 text-xs"
        >
          <Trans>Alongside Op {previous}</Trans>
        </ToggleGroupItem>
      </ToggleGroup>
      {takesRules && (
        <FieldRuleButton
          row={row}
          name="operationOrder"
          label={t`Operation order`}
          returnType={{ type: "enum", listOptions: methodOperationOrders }}
          className="-ml-2"
        />
      )}
      <p className="min-w-0 text-xs text-muted-foreground text-pretty">
        {alongside ? (
          <Trans>
            Runs at the same time as {together}. The next operation waits for
            all of them.
          </Trans>
        ) : waitsFor.length > 0 ? (
          <Plural
            value={waitsFor.length}
            one={`Starts when ${before} is done.`}
            other={`Starts when ${before} are all done.`}
          />
        ) : null}
      </p>
    </div>
  );
}
