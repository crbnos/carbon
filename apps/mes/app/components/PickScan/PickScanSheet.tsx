// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  Button,
  cn,
  Modal,
  ModalBody,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  useViewport
} from "@carbon/react";
import { formatQuantity } from "@carbon/utils/format";
import { Trans, useLingui } from "@lingui/react/macro";
import { useLocale } from "@react-aria/i18n";
import {
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useRef,
  useState
} from "react";
import { LuCheck, LuMinus, LuPlus, LuTriangleAlert, LuX } from "react-icons/lu";
import type { LiveStorageUnit } from "#/services/types";
import { splitPickScan } from "#/utils/pickScan";
import type { PickScanSheetState } from "./usePickScan";

type PickResult = Extract<PickScanSheetState, { kind: "pick" }>["result"];
type RefusedSheet = Extract<PickScanSheetState, { kind: "refused" }>;

type PickProps = {
  result: PickResult;
  /** Where the item sits, from the list already on screen: a hint only. */
  bins: LiveStorageUnit[];
  isConfirming: boolean;
  onConfirm: (quantity: number) => void;
  onDismiss: () => void;
};

/**
 * The scanner's answer. On a phone it fills the screen, green or red, so the
 * picker reads it at arm's length with the parts in the other hand. On a
 * tablet or a desk it is a modal over the list: both modals stay mounted and
 * close through `open`, showing the last scan while they animate out.
 */
export function PickScanSheet({
  sheet,
  bins,
  isConfirming,
  onConfirm,
  onDismiss
}: {
  sheet: PickScanSheetState | null;
  bins: LiveStorageUnit[];
  isConfirming: boolean;
  onConfirm: (quantity: number) => void;
  onDismiss: () => void;
}) {
  const { isPhone } = useViewport();
  const pick = useLast(sheet?.kind === "pick" ? sheet.result : null);
  const refused = useLast(sheet?.kind === "refused" ? sheet : null);

  if (isPhone) {
    if (sheet?.kind === "refused") {
      return <PhoneRefused sheet={sheet} onDismiss={onDismiss} />;
    }
    if (sheet?.kind !== "pick") return null;
    return (
      <PhonePick
        key={countKey(sheet.result)}
        result={sheet.result}
        bins={bins}
        isConfirming={isConfirming}
        onConfirm={onConfirm}
        onDismiss={onDismiss}
      />
    );
  }

  return (
    <>
      <Modal
        open={sheet?.kind === "pick"}
        onOpenChange={(open) => !open && !isConfirming && onDismiss()}
      >
        {pick && (
          <PickContent
            key={countKey(pick)}
            result={pick}
            bins={bins}
            isConfirming={isConfirming}
            onConfirm={onConfirm}
            onDismiss={onDismiss}
          />
        )}
      </Modal>
      <Modal
        open={sheet?.kind === "refused"}
        onOpenChange={(open) => !open && onDismiss()}
      >
        {refused && <RefusedContent sheet={refused} onDismiss={onDismiss} />}
      </Modal>
    </>
  );
}

/** A new scan starts its count afresh. */
function countKey(result: PickResult) {
  return result.targets.map((t) => `${t.lineId}:${t.picked}`).join();
}

/** The last value that was not null: what a closing modal keeps showing. */
function useLast<T>(value: T | null): T | null {
  const [last, setLast] = useState(value);
  if (value !== null && value !== last) setLast(value);
  return value ?? last;
}

/** The count the picker took, and how it splits across the kits. */
function usePickCount(result: PickResult, bins: LiveStorageUnit[]) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const { item, total, targets } = result;
  const [count, setCount] = useState(total);
  const format = (value: number) => formatQuantity(value, locale);
  const split = splitPickScan(targets, count);
  const shelves = bins.filter((bin) => bin.quantity > 0);

  return {
    count,
    total,
    canLower: count > Math.min(1, total),
    canRaise: count < total,
    step: (delta: number) =>
      setCount((current) => Math.min(total, Math.max(1, current + delta))),
    format,
    unit: item.unitOfMeasureCode ? ` ${item.unitOfMeasureCode}` : "",
    /** Each kit with what this count puts in it. */
    kits: targets.map((target) => ({
      ...target,
      into: split.find((s) => s.lineId === target.lineId)?.quantity ?? 0,
      label: [target.kit.jobId, target.kit.operation, target.kit.workCenter]
        .filter(Boolean)
        .join(" · "),
      /** Where in the job the parts go, under its job on a narrow screen. */
      step: [target.kit.operation, target.kit.workCenter]
        .filter(Boolean)
        .join(" · ")
    })),
    shelves: shelves
      .map((bin) =>
        shelves.length > 1
          ? `${bin.name ?? t`Location not known`} (${format(bin.quantity)})`
          : (bin.name ?? t`Location not known`)
      )
      .join(" · ")
  };
}

function RefusedContent({
  sheet,
  onDismiss
}: {
  sheet: RefusedSheet;
  onDismiss: () => void;
}) {
  return (
    <ModalContent size="small" role="alertdialog">
      <ModalHeader className="items-center text-center sm:text-center">
        <span className="mb-2 flex size-12 items-center justify-center rounded-full bg-red-100 text-red-700 dark:bg-red-500/15 dark:text-red-400">
          <LuX className="size-6" aria-hidden />
        </span>
        <ModalTitle>{sheet.title}</ModalTitle>
        {sheet.detail && (
          <ModalDescription className="break-words">
            {sheet.detail}
          </ModalDescription>
        )}
      </ModalHeader>
      <ModalBody>
        <p className="text-center text-sm text-muted-foreground">
          <Trans>Scan the next item to continue.</Trans>
        </p>
      </ModalBody>
      <ModalFooter>
        <Button size="lg" variant="secondary" onClick={onDismiss}>
          <Trans>Close</Trans>
        </Button>
      </ModalFooter>
    </ModalContent>
  );
}

function PickContent({
  result,
  bins,
  isConfirming,
  onConfirm,
  onDismiss
}: PickProps) {
  const { t } = useLingui();
  const { item } = result;
  const pick = usePickCount(result, bins);
  const confirmButton = useRef<HTMLButtonElement>(null);

  return (
    <ModalContent
      size="large"
      // The body's steppers come first; the confirm is what Enter should do.
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        confirmButton.current?.focus();
      }}
    >
      <ModalHeader>
        <div className="flex items-center gap-3 pr-8">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-400">
            <LuCheck className="size-5" aria-hidden />
          </span>
          <div className="flex min-w-0 flex-1 flex-col gap-0.5 text-left">
            <ModalTitle className="truncate">{item.name}</ModalTitle>
            <ModalDescription className="truncate">
              {[item.readableId, pick.shelves].filter(Boolean).join(" · ")}
            </ModalDescription>
          </div>
        </div>
      </ModalHeader>
      <ModalBody className="flex flex-col gap-4">
        <div className="flex items-center gap-4 rounded-lg border bg-muted/40 p-4">
          <Button
            size="lg"
            variant="secondary"
            isIcon
            className="size-14 shrink-0"
            aria-label={t`One less`}
            isDisabled={isConfirming || !pick.canLower}
            onClick={() => pick.step(-1)}
          >
            <LuMinus className="size-6" />
          </Button>
          <div className="flex min-w-0 flex-1 flex-col items-center">
            <span className="text-xs text-muted-foreground">
              <Trans>Grab</Trans>
            </span>
            <span className="text-5xl font-semibold leading-tight tabular-nums">
              {pick.format(pick.count)}
              <span className="text-xl font-medium text-muted-foreground">
                {pick.unit}
              </span>
            </span>
            {pick.count < pick.total && (
              <span className="flex items-center gap-1 text-sm text-muted-foreground">
                <LuTriangleAlert
                  className="size-4 text-amber-500"
                  aria-hidden
                />
                {t`${pick.format(pick.total - pick.count)}${pick.unit} short`}
              </span>
            )}
          </div>
          <Button
            size="lg"
            variant="secondary"
            isIcon
            className="size-14 shrink-0"
            aria-label={t`One more`}
            isDisabled={isConfirming || !pick.canRaise}
            onClick={() => pick.step(1)}
          >
            <LuPlus className="size-6" />
          </Button>
        </div>
        {pick.kits.length > 1 && (
          <div className="flex flex-col gap-2">
            <span className="text-xs text-muted-foreground">
              <Trans>Kits</Trans>
            </span>
            <ul className="divide-y rounded-lg border">
              {pick.kits.map((kit) => (
                <li
                  key={kit.lineId}
                  className={cn(
                    "flex items-center gap-4 px-4 py-3 text-sm",
                    kit.into === 0 && "text-muted-foreground"
                  )}
                >
                  <span className="min-w-0 flex-1 truncate">{kit.label}</span>
                  <span className="shrink-0 text-base font-medium tabular-nums">
                    {pick.format(kit.into)}
                    {kit.into < kit.outstanding && (
                      <span className="text-muted-foreground">
                        {` / ${pick.format(kit.outstanding)}`}
                      </span>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </ModalBody>
      <ModalFooter>
        <Button
          size="lg"
          variant="secondary"
          isDisabled={isConfirming}
          onClick={onDismiss}
        >
          <Trans>Cancel</Trans>
        </Button>
        <Button
          ref={confirmButton}
          size="lg"
          leftIcon={<LuCheck />}
          isLoading={isConfirming}
          isDisabled={isConfirming}
          onClick={() => onConfirm(pick.count)}
        >
          {t`Picked ${pick.format(pick.count)}${pick.unit}`}
        </Button>
      </ModalFooter>
    </ModalContent>
  );
}

/**
 * A phone sheet over the whole screen. The native modal `<dialog>` keeps focus
 * inside it and the list behind it out of reach, and Escape closes it.
 */
function PhoneSheet({
  role = "dialog",
  labelledBy,
  label,
  initialFocus,
  onClose,
  className,
  children
}: {
  role?: "dialog" | "alertdialog";
  labelledBy?: string;
  label?: string;
  /** What has focus on open, instead of the first control. */
  initialFocus?: RefObject<HTMLElement | null>;
  onClose: () => void;
  className: string;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (!element.open) element.showModal();
    initialFocus?.current?.focus();
    return () => element.close();
  }, [initialFocus]);

  return (
    <dialog
      ref={dialog}
      role={role}
      aria-labelledby={labelledBy}
      aria-label={label}
      className={cn(
        "m-0 size-full max-h-none max-w-none border-0 p-0 backdrop:bg-transparent open:flex",
        className
      )}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      {children}
    </dialog>
  );
}

function PhoneRefused({
  sheet,
  onDismiss
}: {
  sheet: RefusedSheet;
  onDismiss: () => void;
}) {
  const titleId = useId();
  return (
    <PhoneSheet
      role="alertdialog"
      labelledBy={titleId}
      onClose={onDismiss}
      className="bg-red-600 text-white"
    >
      {/* The whole screen is the tap that dismisses it. */}
      <button
        type="button"
        // A ring round the whole screen marks nothing a picker can miss.
        className="flex flex-1 flex-col items-center justify-center gap-4 p-6 text-center outline-none"
        onClick={onDismiss}
      >
        <LuX className="size-20" aria-hidden />
        <span id={titleId} className="text-4xl font-bold">
          {sheet.title}
        </span>
        {sheet.detail && (
          <span className="max-w-full break-words text-xl">{sheet.detail}</span>
        )}
        <span className="mt-8 text-base opacity-80">
          <Trans>Tap or scan to continue</Trans>
        </span>
      </button>
    </PhoneSheet>
  );
}

function PhonePick({
  result,
  bins,
  isConfirming,
  onConfirm,
  onDismiss
}: PickProps) {
  const { t } = useLingui();
  const { item } = result;
  const pick = usePickCount(result, bins);
  const confirmButton = useRef<HTMLButtonElement>(null);

  return (
    <PhoneSheet
      label={t`Pick ${item.name}`}
      initialFocus={confirmButton}
      onClose={() => !isConfirming && onDismiss()}
      className="flex-col bg-emerald-600 text-white"
    >
      <div className="flex flex-1 flex-col items-center justify-center gap-2 overflow-y-auto p-6 text-center">
        <p className="text-2xl font-medium">{item.name}</p>
        <p className="font-mono text-lg opacity-90">{item.readableId}</p>
        {pick.shelves && <p className="text-lg opacity-90">{pick.shelves}</p>}
        <p className="mt-4 text-3xl font-semibold">
          <Trans>Grab</Trans>
        </p>
        <p className="text-8xl font-bold tabular-nums leading-none">
          {pick.format(pick.count)}
          <span className="text-4xl font-semibold">{pick.unit}</span>
        </p>
        {pick.count < pick.total && (
          <p className="text-xl font-medium">
            {t`${pick.format(pick.total - pick.count)}${pick.unit} short`}
          </p>
        )}
        {pick.kits.length > 1 && (
          <ul className="mt-4 w-full max-w-md divide-y divide-white/30 rounded-lg bg-white/15 text-left text-lg">
            {pick.kits.map((kit) => (
              <li
                key={kit.lineId}
                className={cn(
                  "flex items-center justify-between gap-4 px-4 py-3",
                  kit.into === 0 && "opacity-60"
                )}
              >
                {/* Two lines, so a long operation wraps rather than cuts
                    off the kit it names. */}
                <span className="flex min-w-0 flex-col">
                  <span className="font-medium">
                    {kit.kit.jobId ?? kit.step}
                  </span>
                  {kit.kit.jobId && kit.step && (
                    <span className="break-words text-base opacity-80">
                      {kit.step}
                    </span>
                  )}
                </span>
                <span className="shrink-0 text-2xl font-bold tabular-nums">
                  {pick.format(kit.into)}
                  {kit.into < kit.outstanding &&
                    ` / ${pick.format(kit.outstanding)}`}
                </span>
              </li>
            ))}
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
            isDisabled={isConfirming || !pick.canLower}
            onClick={() => pick.step(-1)}
          >
            <LuMinus />
          </Button>
          <Button
            size="lg"
            variant="secondary"
            className="h-20 flex-1 text-3xl"
            aria-label={t`One more`}
            isDisabled={isConfirming || !pick.canRaise}
            onClick={() => pick.step(1)}
          >
            <LuPlus />
          </Button>
        </div>
        <Button
          ref={confirmButton}
          size="lg"
          className="h-20 bg-white text-2xl text-emerald-700 hover:bg-white/90"
          leftIcon={<LuCheck />}
          isLoading={isConfirming}
          isDisabled={isConfirming}
          onClick={() => onConfirm(pick.count)}
        >
          {t`Picked ${pick.format(pick.count)}${pick.unit}`}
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
    </PhoneSheet>
  );
}
