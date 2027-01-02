// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { equals } from "@carbon/database/precision";
import {
  ChoiceCardGroup,
  cn,
  FormControl,
  FormLabel,
  Input,
  NumberDecrementStepper,
  NumberField,
  NumberIncrementStepper,
  NumberInput,
  NumberInputGroup,
  NumberInputStepper,
  VStack
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { useNumberFormatter } from "@react-aria/i18n";
import { useId, useState } from "react";
import {
  LuChevronDown,
  LuChevronUp,
  LuDownload,
  LuPrinter
} from "react-icons/lu";
import { usePrinting } from "#/hooks";
import { decimalInput } from "#/utils/display";
import {
  containerCount,
  fillRemarks,
  linesMatch,
  linesTotal,
  MAX_PARTIAL_ID_TAG_REMARKS,
  MAX_PARTIAL_ID_TAGS,
  type PrinterPlace,
  rebuildTagLines,
  splitIntoContainers,
  type TagDraftLine
} from "#/utils/partialIdTags";
import { GridCellInput } from "./GridCellInput";

/** The printer choice that sends nothing and offers the files instead. */
const DOWNLOAD = "download";

/** A line as the operator typed it: "12." stays on screen while it reads 12. */
type DraftLine = Omit<TagDraftLine, "quantity"> & { text: string };

const toLine = ({ text, ...line }: DraftLine): TagDraftLine => ({
  ...line,
  quantity: Number(text) || 0
});

/**
 * The tags of one Log completed: the quantity per container, the lines it
 * splits into, the shared remarks and the printer. Lines rebuild in the
 * handlers that change them, never in an effect. Each line keeps the text
 * typed; its quantity is read from it. A rebuild keeps typed remarks by
 * position (`rebuildTagLines`) and says what it threw away (`lost`).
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

  // What the last rebuild threw away of what the operator typed; cleared by
  // their next line edit.
  const [lost, setLost] = useState({ quantities: false, remarks: false });

  const split = (nextTotal: number, nextPerContainer: number) => {
    const rebuilt = rebuildTagLines(
      drafts.map(toLine),
      splitIntoContainers(nextTotal, nextPerContainer),
      remarks
    );
    setDrafts(
      rebuilt.lines.map(({ quantity, ...line }) => ({
        ...line,
        text: String(quantity)
      }))
    );
    setLost(rebuilt.lost);
  };
  const clearLost = () => setLost({ quantities: false, remarks: false });

  return {
    perContainer,
    lines: drafts.map(toLine),
    typed: drafts.map((line) => line.text),
    lost,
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
      clearLost();
      setDrafts((current) =>
        current.map((line, i) =>
          i === index ? { ...line, text, quantityEdited: true } : line
        )
      );
    },
    setLineRemarks: (index: number, value: string) => {
      clearLost();
      setDrafts((current) =>
        current.map((line, i) =>
          i === index ? { ...line, remarks: value, remarksEdited: true } : line
        )
      );
    },
    setPrinter
  };
}

type PartialIdTagDraft = ReturnType<typeof usePartialIdTagDraft>;

/** The tag fields under the switch. */
export function PartialIdTagFields({
  draft,
  total: totalQuantity,
  formatOptions,
  isDisabled = false
}: {
  draft: PartialIdTagDraft;
  /** The logged quantity the lines must add up to. */
  total: number;
  /** The quantity field's format, so the total reads as the quantity does. */
  formatOptions: Intl.NumberFormatOptions;
  /** Locked while the log is in flight: the tags were taken at submit, so a
   *  later edit would never reach the saved tags. */
  isDisabled?: boolean;
}) {
  const { t } = useLingui();
  const perContainerId = useId();
  const remarksId = useId();
  const max = MAX_PARTIAL_ID_TAGS;

  return (
    <VStack spacing={4}>
      {/* Unnamed, so the log's form does not post it: only the lines are
          saved, in their own request. */}
      <FormControl isDisabled={isDisabled}>
        <FormLabel htmlFor={perContainerId}>
          <Trans>Quantity per container</Trans>
        </FormLabel>
        <NumberField
          id={perContainerId}
          value={draft.perContainer}
          onChange={draft.setPerContainer}
          minValue={0}
          formatOptions={formatOptions}
          isDisabled={isDisabled}
        >
          <NumberInputGroup className="relative">
            <NumberInput size="lg" />
            <NumberInputStepper>
              <NumberIncrementStepper>
                <LuChevronUp size="1em" strokeWidth="3" />
              </NumberIncrementStepper>
              <NumberDecrementStepper>
                <LuChevronDown size="1em" strokeWidth="3" />
              </NumberDecrementStepper>
            </NumberInputStepper>
          </NumberInputGroup>
        </NumberField>
      </FormControl>
      {draft.count > max && (
        <p role="alert" className="text-sm text-destructive">
          {t`At most ${max} tags per log`}
        </p>
      )}
      {draft.lines.length > 0 && (
        <TagLinesTable draft={draft} isDisabled={isDisabled} />
      )}
      <FormControl isDisabled={isDisabled}>
        <FormLabel htmlFor={remarksId}>
          <Trans>Remarks</Trans>
        </FormLabel>
        <Input
          id={remarksId}
          size="lg"
          maxLength={MAX_PARTIAL_ID_TAG_REMARKS}
          value={draft.remarks}
          isDisabled={isDisabled}
          onChange={(e) => draft.setRemarks(e.target.value)}
        />
      </FormControl>
      <TagTotals
        draft={draft}
        total={totalQuantity}
        formatOptions={formatOptions}
      />
      <ChoiceCardGroup
        label={t`Printer`}
        value={draft.printer}
        onChange={draft.setPrinter}
        direction="grid"
        options={[
          ...draft.printerRoutes.map((route) => ({
            value: route.id,
            title: route.name,
            // Not the printer's media size: a tag always prints at 4x6.
            description: route.format.toUpperCase(),
            icon: <LuPrinter />,
            disabled: isDisabled
          })),
          {
            value: DOWNLOAD,
            title: t`Download`,
            icon: <LuDownload />,
            disabled: isDisabled
          }
        ]}
      />
    </VStack>
  );
}

/** One row per tag: its quantity and remarks, as a grid of cells. */
function TagLinesTable({
  draft,
  isDisabled
}: {
  draft: PartialIdTagDraft;
  isDisabled: boolean;
}) {
  const { t } = useLingui();
  const count = draft.lines.length;
  return (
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
            // Lines are positions: a rebuild keeps typed remarks by position,
            // so the index is the line's identity.
            return (
              // react-doctor-disable-next-line react-doctor/no-array-index-as-key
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
                    disabled={isDisabled}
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
                    maxLength={MAX_PARTIAL_ID_TAG_REMARKS}
                    value={line.remarks}
                    disabled={isDisabled}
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
  );
}

/** The lines' total against the logged quantity, and why Log is disabled. */
function TagTotals({
  draft,
  total: totalQuantity,
  formatOptions
}: {
  draft: PartialIdTagDraft;
  total: number;
  formatOptions: Intl.NumberFormatOptions;
}) {
  const { t } = useLingui();
  const numberFormatter = useNumberFormatter(formatOptions);
  const sum = linesTotal(draft.lines);
  const matches = linesMatch(totalQuantity, draft.lines);
  const tagged = numberFormatter.format(sum);
  const total = numberFormatter.format(totalQuantity);
  const difference = numberFormatter.format(Math.abs(totalQuantity - sum));
  const count = draft.lines.length;
  const hint = useTagHint(totalQuantity, draft);
  const lost = useLostHint(draft.lost);

  // Always in the page, even empty: a live region announces only changes to
  // one already there.
  return (
    <div
      role="status"
      aria-live="polite"
      className={cn(
        "flex w-full flex-wrap items-center justify-between gap-x-4 gap-y-1 text-sm tabular-nums",
        // No lines yet is a step to take, not a mistake.
        matches || count === 0 ? "text-muted-foreground" : "text-destructive"
      )}
    >
      {count > 0 && <span>{t`${tagged} of ${total}`}</span>}
      {count > 0 && !equals(sum, totalQuantity) && (
        <span>{t`Difference: ${difference}`}</span>
      )}
      {hint && <span>{hint}</span>}
      {lost && <span className="w-full text-muted-foreground">{lost}</span>}
    </div>
  );
}

/** What the last split of the lines replaced of what the operator typed. */
function useLostHint(lost: PartialIdTagDraft["lost"]): string | null {
  const { t } = useLingui();
  if (lost.quantities && lost.remarks) {
    return t`The tags were split again: the quantities you typed were replaced, and remarks typed on removed tags were dropped`;
  }
  if (lost.quantities) {
    return t`The tags were split again: the quantities you typed were replaced`;
  }
  if (lost.remarks) {
    return t`The tags were split again: remarks typed on removed tags were dropped`;
  }
  return null;
}

/**
 * Why Log is disabled (`linesMatch`), when the total and difference do not
 * say it. Past the cap, the alert above says it.
 */
function useTagHint(
  totalQuantity: number,
  draft: PartialIdTagDraft
): string | null {
  // Its own `useLingui`: the macro rewrites only a `t` it binds, never one
  // passed in, so a passed `t` would leave these strings untranslated.
  const { t } = useLingui();
  if (!(totalQuantity > 0)) return t`Enter a quantity to log`;
  if (draft.lines.length === 0 && draft.count <= MAX_PARTIAL_ID_TAGS) {
    return t`Enter a quantity per container`;
  }
  if (draft.lines.some((line) => !(line.quantity > 0))) {
    return t`Every tag needs a quantity above 0`;
  }
  return null;
}
