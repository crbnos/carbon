// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { equals } from "@carbon/database/precision";
import { NumberControlled } from "@carbon/form";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  ChoiceCardGroup,
  cn,
  FormControl,
  FormLabel,
  Input,
  Spinner,
  VStack
} from "@carbon/react";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { useNumberFormatter } from "@react-aria/i18n";
import { useId, useState } from "react";
import {
  LuCircleCheck,
  LuDownload,
  LuPrinter,
  LuTriangleAlert
} from "react-icons/lu";
import { usePrinting } from "#/hooks";
import { decimalInput } from "#/utils/display";
import {
  containerCount,
  fillRemarks,
  linesMatch,
  linesTotal,
  MAX_PARTIAL_ID_TAGS,
  type PartialIdTagLine,
  splitIntoContainers
} from "#/utils/partialIdTags";
import { path } from "#/utils/path";

/** The printer choice that sends nothing and offers the files instead. */
const DOWNLOAD = "download";

// A bare cell input, as CellInput in BatchCompleteModal: no stepper chrome,
// full cell, focus ring inset so it never breaks the grid lines.
const cellInputClass =
  "block h-full min-h-12 w-full bg-transparent px-3 font-mono text-base tabular-nums outline-none transition-colors focus:ring-2 focus:ring-inset focus:ring-ring";

/**
 * The tags of one Log completed: the quantity per container, the lines it
 * splits into, the shared remarks and the printer. Lines rebuild in the
 * handlers that change them, never in an effect.
 */
export function usePartialIdTagDraft({
  total,
  locationId,
  workCenterId
}: {
  total: number;
  locationId: string | undefined;
  workCenterId: string | undefined;
}) {
  const { printerRoutes, resolvePrinterRoute } = usePrinting();
  const [perContainer, setPerContainerValue] = useState(0);
  const [lines, setLines] = useState<PartialIdTagLine[]>([]);
  // What the operator typed in each line's quantity, so "12." stays on screen
  // while the number reads 12.
  const [typed, setTyped] = useState<string[]>([]);
  const [remarks, setRemarksValue] = useState("");
  // The work center's printer, else the first printer, else Download: the
  // same preselection as PrintButton.
  const [printer, setPrinter] = useState(
    () =>
      resolvePrinterRoute(locationId, "workCenter", workCenterId)?.id ??
      printerRoutes[0]?.id ??
      DOWNLOAD
  );

  const split = (nextTotal: number, nextPerContainer: number) => {
    const quantities = splitIntoContainers(nextTotal, nextPerContainer);
    setLines(
      quantities.map((quantity) => ({
        quantity,
        remarks,
        remarksEdited: false
      }))
    );
    setTyped(quantities.map((quantity) => String(quantity)));
  };

  return {
    perContainer,
    lines,
    typed,
    remarks,
    printer,
    printerRoutes,
    /** The chosen printer; null when the operator chose Download. */
    printerRoute: printerRoutes.find((route) => route.id === printer) ?? null,
    /** How many tags the quantity per container makes, before the cap. */
    count: containerCount(total, perContainer),
    setPerContainer: (value: number) => {
      setPerContainerValue(value);
      split(total, value);
    },
    /** The logged quantity changed: split it again at the same quantity per container. */
    rebuild: (nextTotal: number) => split(nextTotal, perContainer),
    setRemarks: (value: string) => {
      setRemarksValue(value);
      setLines((current) => fillRemarks(current, value));
    },
    setLineQuantity: (index: number, value: string) => {
      const text = decimalInput(value);
      setTyped((current) => current.map((t, i) => (i === index ? text : t)));
      setLines((current) =>
        current.map((line, i) =>
          i === index ? { ...line, quantity: Number(text) || 0 } : line
        )
      );
    },
    setLineRemarks: (index: number, value: string) =>
      setLines((current) =>
        current.map((line, i) =>
          i === index ? { ...line, remarks: value, remarksEdited: true } : line
        )
      ),
    setPrinter
  };
}

type PartialIdTagDraft = ReturnType<typeof usePartialIdTagDraft>;

/** The tag fields under the switch. */
export function PartialIdTagFields({
  draft,
  total: totalQuantity,
  formatOptions
}: {
  draft: PartialIdTagDraft;
  /** The logged quantity the lines must add up to. */
  total: number;
  /** The quantity field's format, so the total reads as the quantity does. */
  formatOptions: Intl.NumberFormatOptions;
}) {
  const { t } = useLingui();
  const numberFormatter = useNumberFormatter(formatOptions);
  const remarksId = useId();
  const sum = linesTotal(draft.lines);
  const matches = linesMatch(totalQuantity, draft.lines);
  const tagged = numberFormatter.format(sum);
  const total = numberFormatter.format(totalQuantity);
  const difference = numberFormatter.format(Math.abs(totalQuantity - sum));
  const count = draft.lines.length;
  const max = MAX_PARTIAL_ID_TAGS;

  return (
    <VStack spacing={4}>
      <NumberControlled
        name="quantityPerContainer"
        label={t`Quantity per container`}
        value={draft.perContainer}
        onChange={draft.setPerContainer}
        minValue={0}
        formatOptions={formatOptions}
        size="lg"
      />
      {draft.count > max && (
        <p role="alert" className="text-sm text-destructive">
          {t`At most ${max} tags per log`}
        </p>
      )}
      {count > 0 && (
        <div className="w-full overflow-hidden rounded-lg border border-border bg-card">
          <table className="w-full border-separate border-spacing-0 text-sm">
            <thead>
              <tr>
                <th className="border-b border-r border-border px-3 py-2 text-left font-medium text-muted-foreground">
                  <Trans>Tag</Trans>
                </th>
                <th className="w-[140px] border-b border-r border-border px-3 py-2 text-right font-medium text-muted-foreground">
                  <Trans>Quantity</Trans>
                </th>
                <th className="border-b border-border px-3 py-2 text-left font-medium text-muted-foreground">
                  <Trans>Remarks</Trans>
                </th>
              </tr>
            </thead>
            <tbody>
              {draft.lines.map((line, index) => {
                const n = index + 1;
                const isLast = n === count;
                // Lines are positions: a rebuild replaces them all.
                return (
                  <tr key={index}>
                    <td
                      className={cn(
                        "whitespace-nowrap border-r border-border px-3 py-2 align-middle font-medium tabular-nums",
                        !isLast && "border-b"
                      )}
                    >
                      {t`Tag ${n} of ${count}`}
                    </td>
                    <td
                      className={cn(
                        "border-r border-border p-0 align-middle",
                        !isLast && "border-b"
                      )}
                    >
                      <input
                        type="text"
                        inputMode="decimal"
                        aria-label={t`Quantity of tag ${n}`}
                        aria-invalid={line.quantity > 0 ? undefined : true}
                        value={draft.typed[index] ?? ""}
                        onFocus={(e) => e.currentTarget.select()}
                        onChange={(e) =>
                          draft.setLineQuantity(index, e.target.value)
                        }
                        className={cn(
                          cellInputClass,
                          "text-right",
                          !(line.quantity > 0) &&
                            "ring-2 ring-inset ring-destructive"
                        )}
                      />
                    </td>
                    <td
                      className={cn(
                        "border-border p-0 align-middle",
                        !isLast && "border-b"
                      )}
                    >
                      <input
                        type="text"
                        aria-label={t`Remarks of tag ${n}`}
                        value={line.remarks}
                        onChange={(e) =>
                          draft.setLineRemarks(index, e.target.value)
                        }
                        className={cn(cellInputClass, "font-sans")}
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <FormControl>
        <FormLabel htmlFor={remarksId}>
          <Trans>Remarks</Trans>
        </FormLabel>
        <Input
          id={remarksId}
          size="lg"
          value={draft.remarks}
          onChange={(e) => draft.setRemarks(e.target.value)}
        />
      </FormControl>
      {count > 0 && (
        <div
          className={cn(
            "flex w-full items-center justify-between gap-4 text-sm tabular-nums",
            matches ? "text-muted-foreground" : "text-destructive"
          )}
        >
          <span>{t`${tagged} of ${total}`}</span>
          {!equals(sum, totalQuantity) && (
            <span>{t`Difference: ${difference}`}</span>
          )}
        </div>
      )}
      <ChoiceCardGroup
        label={t`Printer`}
        value={draft.printer}
        onChange={draft.setPrinter}
        direction="grid"
        options={[
          ...draft.printerRoutes.map((route) => ({
            value: route.id,
            title: route.name,
            description: [route.format.toUpperCase(), route.mediaSizeId]
              .filter(Boolean)
              .join(" · "),
            icon: <LuPrinter />
          })),
          { value: DOWNLOAD, title: t`Download`, icon: <LuDownload /> }
        ]}
      />
    </VStack>
  );
}

/** Where the tag save stands, after the quantity is logged. */
export type PartialIdTagsSave =
  | { status: "saving" }
  | { status: "saved"; ids: string[]; printFailed: boolean }
  | { status: "failed"; message: string };

/** What happened to the tags once the quantity is logged. */
export function PartialIdTagsOutcome({
  save,
  printerName,
  onRetry
}: {
  save: PartialIdTagsSave;
  /** The printer the tags went to; null when the operator chose Download. */
  printerName: string | null;
  /** Sends the same tags again, without logging the quantity again. */
  onRetry: () => void;
}) {
  const { t } = useLingui();

  if (save.status === "saving") {
    return (
      <div className="flex w-full items-center gap-3 rounded-lg border bg-card px-4 py-3 text-sm">
        <Spinner className="size-4" />
        <Trans>Saving the partial ID tags...</Trans>
      </div>
    );
  }

  if (save.status === "failed") {
    return (
      <Alert variant="destructive">
        <LuTriangleAlert className="h-4 w-4" />
        <AlertTitle>
          <Trans>The quantity is logged. The tags were not saved.</Trans>
        </AlertTitle>
        <AlertDescription>
          <VStack spacing={2}>
            {save.message && <span>{save.message}</span>}
            <Button variant="secondary" size="lg" onClick={onRetry}>
              <Trans>Try again</Trans>
            </Button>
          </VStack>
        </AlertDescription>
      </Alert>
    );
  }

  const count = save.ids.length;
  if (printerName === null) {
    return (
      <Alert variant="success">
        <LuCircleCheck className="h-4 w-4" />
        <AlertTitle>
          <Plural value={count} one="Saved # tag" other="Saved # tags" />
        </AlertTitle>
        <AlertDescription>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button
              asChild
              variant="secondary"
              size="lg"
              leftIcon={<LuDownload />}
            >
              <a
                href={path.to.file.partialIdTagLabelsPdf(save.ids)}
                target="_blank"
                rel="noreferrer"
              >
                {t`Download PDF`}
              </a>
            </Button>
            <Button
              asChild
              variant="secondary"
              size="lg"
              leftIcon={<LuDownload />}
            >
              <a
                href={path.to.file.partialIdTagLabelsZpl(save.ids)}
                target="_blank"
                rel="noreferrer"
              >
                {t`Download ZPL`}
              </a>
            </Button>
          </div>
        </AlertDescription>
      </Alert>
    );
  }

  if (save.printFailed) {
    return (
      <Alert variant="warning">
        <LuTriangleAlert className="h-4 w-4" />
        <AlertTitle>
          <Trans>The tags are saved, but printing failed</Trans>
        </AlertTitle>
        <AlertDescription>
          <Trans>Reprint them later from the job's Partial ID Tags.</Trans>
        </AlertDescription>
      </Alert>
    );
  }

  return (
    <Alert variant="success">
      <LuCircleCheck className="h-4 w-4" />
      <AlertTitle>
        <Plural
          value={count}
          one={`Sent # tag to ${printerName}`}
          other={`Sent # tags to ${printerName}`}
        />
      </AlertTitle>
    </Alert>
  );
}
