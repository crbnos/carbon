// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Button, cn } from "@carbon/react";
import { formatQuantity } from "@carbon/utils/format";
import { Trans, useLingui } from "@lingui/react/macro";
import { useLocale } from "@react-aria/i18n";
import { useState } from "react";
import { LuCheck, LuMinus, LuPlus, LuX } from "react-icons/lu";
import type { LiveStorageUnit } from "#/services/types";
import { splitPickScan } from "#/utils/pickScan";
import type { PickScanSheetState } from "./usePickScan";

/**
 * The scanner's answer, full screen so the picker reads it at arm's length:
 * green with how many to grab and which box each goes in, or red with why
 * not. Buttons are thumb-sized; one hand holds the parts.
 */
export function PickScanSheet({
  sheet,
  bins,
  isConfirming,
  onConfirm,
  onDismiss
}: {
  sheet: PickScanSheetState;
  /** Where the item sits, from the list already on screen: a hint only. */
  bins: LiveStorageUnit[];
  isConfirming: boolean;
  onConfirm: (quantity: number) => void;
  onDismiss: () => void;
}) {
  if (sheet.kind === "refused") {
    return (
      <button
        type="button"
        role="alertdialog"
        aria-live="assertive"
        className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-4 bg-red-600 p-6 text-center text-white"
        onClick={onDismiss}
      >
        <LuX className="size-20" aria-hidden />
        <p className="text-4xl font-bold">{sheet.title}</p>
        {sheet.detail && (
          <p className="max-w-full break-words text-xl">{sheet.detail}</p>
        )}
        <p className="mt-8 text-base opacity-80">
          <Trans>Tap or scan to continue</Trans>
        </p>
      </button>
    );
  }
  return (
    <PickSheet
      // A new scan starts its count afresh.
      key={sheet.result.targets.map((t) => `${t.lineId}:${t.picked}`).join()}
      result={sheet.result}
      bins={bins}
      isConfirming={isConfirming}
      onConfirm={onConfirm}
      onDismiss={onDismiss}
    />
  );
}

function PickSheet({
  result,
  bins,
  isConfirming,
  onConfirm,
  onDismiss
}: {
  result: Extract<PickScanSheetState, { kind: "pick" }>["result"];
  bins: LiveStorageUnit[];
  isConfirming: boolean;
  onConfirm: (quantity: number) => void;
  onDismiss: () => void;
}) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const { item, total, targets } = result;
  const [count, setCount] = useState(total);
  const step = (delta: number) =>
    setCount((current) => Math.min(total, Math.max(1, current + delta)));
  const split = splitPickScan(targets, count);
  const unit = item.unitOfMeasureCode ? ` ${item.unitOfMeasureCode}` : "";
  const format = (value: number) => formatQuantity(value, locale);
  const shelves = bins.filter((bin) => bin.quantity > 0);

  return (
    <div
      role="dialog"
      aria-modal
      aria-label={t`Pick ${item.name}`}
      className="fixed inset-0 z-50 flex flex-col bg-emerald-600 text-white"
    >
      <div className="flex flex-1 flex-col items-center justify-center gap-2 overflow-y-auto p-6 text-center">
        <p className="text-2xl font-medium">{item.name}</p>
        <p className="font-mono text-lg opacity-90">{item.readableId}</p>
        {shelves.length > 0 && (
          <p className="text-lg opacity-90">
            {shelves
              .map((bin) =>
                shelves.length > 1
                  ? `${bin.name ?? t`Location not known`} (${format(bin.quantity)})`
                  : (bin.name ?? t`Location not known`)
              )
              .join(" · ")}
          </p>
        )}
        <p className="mt-4 text-3xl font-semibold">
          <Trans>Grab</Trans>
        </p>
        <p className="text-8xl font-bold tabular-nums leading-none">
          {format(count)}
          <span className="text-4xl font-semibold">{unit}</span>
        </p>
        {count < total && (
          <p className="text-xl font-medium">
            {t`${format(total - count)}${unit} short`}
          </p>
        )}
        {targets.length > 1 && (
          <ul className="mt-4 w-full max-w-md divide-y divide-white/30 rounded-lg bg-white/15 text-left text-lg">
            {targets.map((target) => {
              const into =
                split.find((s) => s.lineId === target.lineId)?.quantity ?? 0;
              return (
                <li
                  key={target.lineId}
                  className={cn(
                    "flex items-center justify-between gap-4 px-4 py-3",
                    into === 0 && "opacity-60"
                  )}
                >
                  <span className="min-w-0 truncate">
                    {[
                      target.kit.jobId,
                      target.kit.operation,
                      target.kit.workCenter
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                  <span className="shrink-0 text-2xl font-bold tabular-nums">
                    {format(into)}
                    {into < target.outstanding &&
                      ` / ${format(target.outstanding)}`}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      <div className="flex flex-col gap-3 p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
        <div className="flex gap-3">
          <Button
            size="lg"
            variant="secondary"
            className="h-20 flex-1 text-3xl"
            aria-label={t`One less`}
            isDisabled={isConfirming || count <= Math.min(1, total)}
            onClick={() => step(-1)}
          >
            <LuMinus />
          </Button>
          <Button
            size="lg"
            variant="secondary"
            className="h-20 flex-1 text-3xl"
            aria-label={t`One more`}
            isDisabled={isConfirming || count >= total}
            onClick={() => step(1)}
          >
            <LuPlus />
          </Button>
        </div>
        <Button
          size="lg"
          className="h-20 bg-white text-2xl text-emerald-700 hover:bg-white/90"
          leftIcon={<LuCheck />}
          isLoading={isConfirming}
          isDisabled={isConfirming}
          onClick={() => onConfirm(count)}
        >
          {t`Picked ${format(count)}${unit}`}
        </Button>
        <Button
          size="lg"
          variant="ghost"
          className="h-14 text-lg text-white hover:bg-white/15 hover:text-white"
          isDisabled={isConfirming}
          onClick={onDismiss}
        >
          <Trans>Cancel</Trans>
        </Button>
      </div>
    </div>
  );
}
