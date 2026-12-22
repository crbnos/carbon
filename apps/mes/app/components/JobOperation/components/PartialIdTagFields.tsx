// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { equals } from "@carbon/database/precision";
import { NumberControlled } from "@carbon/form";
import {
  ChoiceCardGroup,
  cn,
  FormControl,
  FormLabel,
  Input,
  VStack
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { useNumberFormatter } from "@react-aria/i18n";
import { useId, useState } from "react";
import { LuDownload, LuPrinter } from "react-icons/lu";
import { usePrinting } from "#/hooks";
import { decimalInput } from "#/utils/display";
import {
  containerCount,
  fillRemarks,
  linesMatch,
  linesTotal,
  MAX_PARTIAL_ID_TAGS,
  type PartialIdTagLine,
  type PrinterPlace,
  splitIntoContainers
} from "#/utils/partialIdTags";
import { GridCellInput } from "./GridCellInput";

/** The printer choice that sends nothing and offers the files instead. */
const DOWNLOAD = "download";

/** A line as the operator typed it: "12." stays on screen while it reads 12. */
type DraftLine = Omit<PartialIdTagLine, "quantity"> & { text: string };

/**
 * The tags of one Log completed: the quantity per container, the lines it
 * splits into, the shared remarks and the printer. Lines rebuild in the
 * handlers that change them, never in an effect. Each line keeps the text
 * typed; its quantity is read from it.
 */
export function usePartialIdTagDraft({
  total,
  place
}: {
  total: number;
  place: PrinterPlace | undefined;
}) {
  const { printerRoutes, resolvePrinterRoute } = usePrinting();
  const [perContainer, setPerContainerValue] = useState(0);
  const [drafts, setDrafts] = useState<DraftLine[]>([]);
  const [remarks, setRemarksValue] = useState("");
  // The work center's printer, else the first printer, else Download: the
  // same preselection as PrintButton.
  const [printer, setPrinter] = useState(
    () =>
      resolvePrinterRoute(place?.locationId, "workCenter", place?.workCenterId)
        ?.id ??
      printerRoutes[0]?.id ??
      DOWNLOAD
  );

  const split = (nextTotal: number, nextPerContainer: number) => {
    setDrafts(
      splitIntoContainers(nextTotal, nextPerContainer).map((quantity) => ({
        text: String(quantity),
        remarks,
        remarksEdited: false
      }))
    );
  };

  return {
    perContainer,
    lines: drafts.map(({ text, ...line }): PartialIdTagLine => ({
      ...line,
      quantity: Number(text) || 0
    })),
    typed: drafts.map((line) => line.text),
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
      setDrafts((current) => fillRemarks(current, value));
    },
    setLineQuantity: (index: number, value: string) => {
      const text = decimalInput(value);
      setDrafts((current) =>
        current.map((line, i) => (i === index ? { ...line, text } : line))
      );
    },
    setLineRemarks: (index: number, value: string) =>
      setDrafts((current) =>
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
                      <GridCellInput
                        numeric
                        invalid={!(line.quantity > 0)}
                        aria-label={t`Quantity of tag ${n}`}
                        value={draft.typed[index] ?? ""}
                        onChange={(e) =>
                          draft.setLineQuantity(index, e.target.value)
                        }
                      />
                    </td>
                    <td
                      className={cn(
                        "border-border p-0 align-middle",
                        !isLast && "border-b"
                      )}
                    >
                      <GridCellInput
                        aria-label={t`Remarks of tag ${n}`}
                        value={line.remarks}
                        onChange={(e) =>
                          draft.setLineRemarks(index, e.target.value)
                        }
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
