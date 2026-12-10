// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useAction, useRevalidator } from "@carbon/query";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Modal,
  ModalBody,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  toast,
  VStack
} from "@carbon/react";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { useEffect, useMemo, useRef, useState } from "react";
import { LuChevronDown, LuChevronRight, LuCircleAlert } from "react-icons/lu";
import { UploadCSV } from "~/components/ImportCSVModal/UploadCSV";
import { ImportCsvContext } from "~/components/ImportCSVModal/useCsvContext";
import { useDateFormatter, useRouteData } from "~/hooks";
import type {
  ReceiptSerialImportApplied,
  ReceiptSerialImportLine,
  ReceiptSerialImportPreview
} from "~/modules/inventory/inventory.models";
import {
  indexReceiptTracking,
  matchReceiptSerialImportHeaders,
  RECEIPT_SERIAL_IMPORT_FIELDS,
  type ReceiptSerialImportField
} from "~/modules/inventory/inventory.utils";
import type { ItemTracking, ReceiptLine } from "~/modules/inventory/types";
import { path } from "~/utils/path";
import { useReceiptSaves } from "./useReceiptSaves";

/** The column of each field; null where the person chose none. */
type Mapping = Partial<Record<ReceiptSerialImportField, string | null>>;

// Radix refuses an empty item value: the "no column" choice needs its own.
const NO_COLUMN = "__no_column__";

/** How long the import waits for the receipt's own saves to finish. */
const SAVES_TIMEOUT_MS = 30_000;
/** How long Apply waits for the receipt to show what it wrote before it
 *  offers to read the receipt again. */
const REFRESH_TIMEOUT_MS = 15_000;

/**
 * Imports supplier serial numbers from a CSV onto a Draft purchase order
 * receipt: upload, match the columns, review the proposed quantities and
 * serials, then apply them to the draft. Posting stays a separate step.
 */
export function ReceiptSerialImportModal({
  receiptId,
  canEditQuantities,
  open,
  onClose
}: {
  receiptId: string;
  /** Edit on receipts: needed when the import changes a received quantity. */
  canEditQuantities: boolean;
  open: boolean;
  onClose: () => void;
}) {
  // A new wizard each time it opens: nothing of a closed one carries over.
  const [session, setSession] = useState(0);
  // Apply sent, or applied but not yet on the receipt: closing would leave
  // the person on inputs that may no longer match the draft.
  const [isLocked, setIsLocked] = useState(false);
  const close = () => {
    setIsLocked(false);
    onClose();
    setSession((n) => n + 1);
  };
  return (
    <Modal
      open={open}
      onOpenChange={(next) => {
        if (!next && !isLocked) close();
      }}
    >
      <ModalContent
        size="xlarge"
        onInteractOutside={(event) => event.preventDefault()}
      >
        <ImportWizard
          key={session}
          receiptId={receiptId}
          canEditQuantities={canEditQuantities}
          onLockChange={setIsLocked}
          onDone={close}
        />
      </ModalContent>
    </Modal>
  );
}

type Review = {
  /** The upload and mapping the preview was made from. */
  key: string;
  preview: ReceiptSerialImportPreview;
  /** Apply found the draft changed and made this preview instead. */
  wasStale: boolean;
};

function ImportWizard({
  receiptId,
  canEditQuantities,
  onLockChange,
  onDone
}: {
  receiptId: string;
  canEditQuantities: boolean;
  /** The wizard cannot be dismissed while locked: from Apply sent until its
   *  result shows on the receipt, or until Apply comes back with nothing
   *  written. */
  onLockChange: (locked: boolean) => void;
  onDone: () => void;
}) {
  const { t } = useLingui();
  const saves = useReceiptSaves();

  const [file, setFile] = useState<File | null>(null);
  const [filePath, setFilePath] = useState<string | null>(null);
  const [fileColumns, setFileColumns] = useState<string[] | null>(null);
  const [firstRows, setFirstRows] = useState<Record<string, string>[] | null>(
    null
  );
  // The person's columns: kept across a replaced file while the new file
  // still has each header exactly once.
  const [mapping, setMapping] = useState<Mapping>({});

  const matched = useMemo(
    () =>
      fileColumns
        ? matchReceiptSerialImportHeaders(fileColumns, mapping)
        : { mapping: {}, ambiguous: [] },
    [fileColumns, mapping]
  );
  const columns = matched.mapping;
  const reviewKey = JSON.stringify([filePath, columns]);

  const [unresolved, setUnresolved] = useState<string[] | null>(null);
  const [checkingSaves, setCheckingSaves] = useState(false);
  const [review, setReview] = useState<Review | null>(null);
  const [applied, setApplied] = useState<{
    lines: { receiptLineId: string; receivedQuantity: number }[];
    preview: ReceiptSerialImportPreview;
    unchanged: boolean;
  } | null>(null);

  // A preview answers for the upload and mapping it was asked for; one that
  // lands after the person replaced the file or changed a column is dropped.
  const requested = useRef<string | null>(null);
  const previewFetcher = useAction<{
    data: ReceiptSerialImportPreview | null;
  }>({
    onSuccess: (result) => {
      if (!result.data || requested.current !== reviewKeyRef.current) return;
      setReview({
        key: requested.current,
        preview: result.data,
        wasStale: false
      });
    }
  });
  const applyFetcher = useAction<{ data: ReceiptSerialImportApplied | null }>({
    // Nothing written (refused, failed, or the draft changed): the wizard
    // can close again. A write keeps it locked until the receipt shows it.
    onSettled: (result) => {
      const status = (
        result as { data?: ReceiptSerialImportApplied | null } | undefined
      )?.data?.status;
      if (status !== "applied" && status !== "unchanged") onLockChange(false);
    },
    onSuccess: (result) => {
      const outcome = result.data;
      if (!outcome || !review) return;
      if (outcome.status === "stale") {
        setReview({ ...review, preview: outcome.preview, wasStale: true });
        return;
      }
      setApplied({
        lines: outcome.lines,
        preview: review.preview,
        unchanged: outcome.status === "unchanged"
      });
    }
  });
  const reviewKeyRef = useRef(reviewKey);
  reviewKeyRef.current = reviewKey;

  const shownReview = review?.key === reviewKey ? review : null;
  const isBusy =
    checkingSaves ||
    previewFetcher.state !== "idle" ||
    applyFetcher.state !== "idle" ||
    applied !== null;

  const formOf = (intent: "preview" | "apply") => {
    const form = new FormData();
    form.append("intent", intent);
    form.append("filePath", filePath ?? "");
    form.append("partNumber", columns.partNumber ?? "");
    form.append("serialNumber", columns.serialNumber ?? "");
    if (columns.expirationDate) {
      form.append("expirationDate", columns.expirationDate);
    }
    return form;
  };

  const requestPreview = async () => {
    // The preview reads the draft as the server has it: wait for the serials,
    // quantities and properties still saving, and stop on any that failed.
    setCheckingSaves(true);
    const settled = (await saves?.settle(SAVES_TIMEOUT_MS)) ?? {
      problems: [],
      timedOut: false
    };
    setCheckingSaves(false);
    if (settled.timedOut || settled.problems.length > 0) {
      setUnresolved(
        settled.timedOut
          ? [...settled.problems, t`Changes to the receipt are still saving.`]
          : settled.problems
      );
      return;
    }
    setUnresolved(null);
    requested.current = reviewKey;
    previewFetcher.submit(formOf("preview"), {
      method: "post",
      action: path.to.receiptSerialImport(receiptId)
    });
  };

  const apply = () => {
    if (shownReview?.preview.status !== "ready") return;
    const form = formOf("apply");
    form.append("confirmation", shownReview.preview.confirmation);
    onLockChange(true);
    applyFetcher.submit(form, {
      method: "post",
      action: path.to.receiptSerialImport(receiptId)
    });
  };

  const replaceFile = () => {
    setFile(null);
    setFilePath(null);
    setFileColumns(null);
    setFirstRows(null);
    setReview(null);
    setUnresolved(null);
  };

  const refresh = useAppliedOnReceipt(receiptId, applied, () => {
    toast.success(
      applied?.unchanged
        ? t`The serial numbers were already on the receipt.`
        : t`Serial numbers applied to the receipt.`
    );
    onDone();
  });

  const csv = {
    file,
    fileColumns,
    firstRows,
    filePath,
    setFile,
    setFileColumns: (next: string[] | null) => {
      setFileColumns(next);
      // The columns of the new file, with the person's earlier choices kept
      // where the file still allows them.
      if (next) {
        setMapping(
          (prev) => matchReceiptSerialImportHeaders(next, prev).mapping
        );
      }
    },
    setFirstRows,
    setFilePath
  };

  if (!fileColumns || !filePath) {
    return (
      <ImportCsvContext.Provider value={csv}>
        <UploadCSV
          minRows={1}
          template={{
            fileName: "receipt-serial-numbers.csv",
            headers: ["Part Number", "Serial Number", "Expiration Date"]
          }}
        />
        <ModalFooter>
          <Button variant="secondary" onClick={onDone}>
            <Trans>Cancel</Trans>
          </Button>
        </ModalFooter>
      </ImportCsvContext.Provider>
    );
  }

  const canPreview = !!columns.partNumber && !!columns.serialNumber;
  const preview = shownReview?.preview;

  return (
    <>
      <ModalHeader>
        <ModalTitle>
          <Trans>Import serial numbers</Trans>
        </ModalTitle>
        <ModalDescription>
          {file?.name}{" "}
          <Plural
            value={firstRows?.length ?? 0}
            one="(# row)"
            other="(# rows)"
          />
        </ModalDescription>
      </ModalHeader>
      <ModalBody>
        <VStack spacing={4}>
          <ColumnMapping
            columns={fileColumns}
            mapping={columns}
            ambiguous={matched.ambiguous}
            isDisabled={isBusy}
            onChange={(field, header) => {
              setMapping({ ...columns, [field]: header });
            }}
          />
          {unresolved && (
            <Alert variant="destructive">
              <LuCircleAlert />
              <AlertTitle>
                <Trans>Finish the receipt's changes first</Trans>
              </AlertTitle>
              <AlertDescription>
                <ul className="list-disc pl-4">
                  {unresolved.map((problem) => (
                    <li key={problem}>{problem}</li>
                  ))}
                </ul>
              </AlertDescription>
            </Alert>
          )}
          {shownReview?.wasStale && (
            <Alert variant="warning">
              <LuCircleAlert />
              <AlertTitle>
                <Trans>The receipt changed</Trans>
              </AlertTitle>
              <AlertDescription>
                <Trans>
                  Nothing was applied. Review the updated proposal and apply
                  again.
                </Trans>
              </AlertDescription>
            </Alert>
          )}
          {refresh.isLate && (
            <Alert variant="warning">
              <LuCircleAlert />
              <AlertTitle>
                <Trans>The serial numbers were applied</Trans>
              </AlertTitle>
              <AlertDescription>
                <Trans>
                  The receipt has not shown them yet. Read it again before
                  making other changes.
                </Trans>
              </AlertDescription>
            </Alert>
          )}
          {preview?.status === "invalid" && <ImportIssues preview={preview} />}
          {preview?.status === "ready" && (
            <ImportProposal
              preview={preview}
              canEditQuantities={canEditQuantities}
            />
          )}
        </VStack>
      </ModalBody>
      <ModalFooter>
        {applied ? (
          <>
            <Button
              variant="secondary"
              onClick={() => window.location.reload()}
            >
              <Trans>Reload the page</Trans>
            </Button>
            <Button
              isLoading={refresh.isReading}
              isDisabled={refresh.isReading}
              onClick={refresh.readAgain}
            >
              <Trans>Read the receipt again</Trans>
            </Button>
          </>
        ) : (
          <>
            <Button
              variant="secondary"
              isDisabled={isBusy}
              onClick={replaceFile}
            >
              <Trans>Replace file</Trans>
            </Button>
            <Button
              variant="secondary"
              isDisabled={applyFetcher.state !== "idle"}
              onClick={onDone}
            >
              <Trans>Cancel</Trans>
            </Button>
          </>
        )}
        {applied ? null : preview?.status === "ready" ? (
          <Button
            isLoading={applyFetcher.state !== "idle" || applied !== null}
            isDisabled={
              isBusy || (preview.changesQuantity && !canEditQuantities)
            }
            onClick={apply}
          >
            <Trans>Apply to draft</Trans>
          </Button>
        ) : (
          <Button
            isLoading={checkingSaves || previewFetcher.state !== "idle"}
            isDisabled={isBusy || !canPreview}
            onClick={requestPreview}
          >
            <Trans>Preview</Trans>
          </Button>
        )}
      </ModalFooter>
    </>
  );
}

function ColumnMapping({
  columns,
  mapping,
  ambiguous,
  isDisabled,
  onChange
}: {
  columns: string[];
  mapping: Mapping;
  ambiguous: ReceiptSerialImportField[];
  isDisabled: boolean;
  onChange: (field: ReceiptSerialImportField, header: string | null) => void;
}) {
  const { t } = useLingui();
  const labels: Record<ReceiptSerialImportField, string> = {
    partNumber: t`Part Number`,
    serialNumber: t`Serial Number`,
    expirationDate: t`Expiration Date (optional)`
  };
  const headers = [...new Set(columns.map((c) => c.trim()).filter(Boolean))];
  return (
    <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
      {RECEIPT_SERIAL_IMPORT_FIELDS.map((field) => (
        <div key={field} className="flex flex-col gap-1">
          <label className="text-xs text-muted-foreground">
            {labels[field]}
          </label>
          <Select
            disabled={isDisabled}
            value={mapping[field] === null ? NO_COLUMN : (mapping[field] ?? "")}
            onValueChange={(value) =>
              onChange(field, value === NO_COLUMN ? null : value)
            }
          >
            <SelectTrigger aria-label={labels[field]}>
              <SelectValue placeholder={t`Choose a column`} />
            </SelectTrigger>
            <SelectContent>
              {field === "expirationDate" && (
                <SelectItem value={NO_COLUMN}>{t`None`}</SelectItem>
              )}
              {headers.map((header) => (
                <SelectItem key={header} value={header}>
                  {header}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {ambiguous.includes(field) && (
            <span className="text-xs text-muted-foreground">
              <Trans>More than one column fits. Choose one.</Trans>
            </span>
          )}
        </div>
      ))}
    </div>
  );
}

function ImportIssues({
  preview
}: {
  preview: Extract<ReceiptSerialImportPreview, { status: "invalid" }>;
}) {
  const issueCount = preview.issues.length;
  return (
    <VStack spacing={2}>
      <Alert variant="destructive">
        <LuCircleAlert />
        <AlertTitle>
          <Trans>0 applied</Trans>
        </AlertTitle>
        <AlertDescription>
          <Plural
            value={issueCount}
            one="The file has # problem. Fix the file and replace it: nothing is applied until every row passes."
            other="The file has # problems. Fix the file and replace it: nothing is applied until every row passes."
          />
        </AlertDescription>
      </Alert>
      <div className="max-h-80 w-full overflow-auto rounded-md border">
        <table className="w-full text-sm">
          <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
            <tr>
              <th className="px-3 py-2">
                <Trans>Row</Trans>
              </th>
              <th className="px-3 py-2">
                <Trans>Part</Trans>
              </th>
              <th className="px-3 py-2">
                <Trans>Serial</Trans>
              </th>
              <th className="px-3 py-2">
                <Trans>Problem</Trans>
              </th>
            </tr>
          </thead>
          <tbody>
            {preview.issues.map((issue, at) => (
              <tr
                key={`${issue.line}-${issue.serialNumber}-${at}`}
                className="border-t"
              >
                <td className="px-3 py-2 tabular-nums">
                  {issue.line ?? <Trans>File</Trans>}
                </td>
                <td className="px-3 py-2">{issue.partNumber}</td>
                <td className="px-3 py-2">{issue.serialNumber}</td>
                <td className="px-3 py-2">{issue.message}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </VStack>
  );
}

function ImportProposal({
  preview,
  canEditQuantities
}: {
  preview: Extract<ReceiptSerialImportPreview, { status: "ready" }>;
  canEditQuantities: boolean;
}) {
  return (
    <VStack spacing={3}>
      {preview.changesQuantity && !canEditQuantities && (
        <Alert variant="warning">
          <LuCircleAlert />
          <AlertTitle>
            <Trans>Changing received quantities needs Edit on receipts</Trans>
          </AlertTitle>
        </Alert>
      )}
      <div className="w-full rounded-md border">
        {preview.lines.map((line) => (
          <ProposalLine key={line.purchaseOrderLineId} line={line} />
        ))}
      </div>
      {preview.alsoPosting.length > 0 && (
        <div className="w-full rounded-md border p-3 text-sm">
          <span className="text-xs text-muted-foreground">
            <Trans>Also on this receipt, posting with it</Trans>
          </span>
          <ul className="mt-1">
            {preview.alsoPosting.map((other) =>
              other.type === "line" ? (
                <li key={other.receiptLineId}>
                  {other.partNumber}:{" "}
                  <span className="tabular-nums">{other.receivedQuantity}</span>
                </li>
              ) : (
                <li key={other.fixedAssetLineId}>
                  <Trans>Fixed asset {other.serialNumber}</Trans>
                </li>
              )
            )}
          </ul>
        </div>
      )}
    </VStack>
  );
}

function ProposalLine({ line }: { line: ReceiptSerialImportLine }) {
  const { t } = useLingui();
  const { formatDate } = useDateFormatter();
  // Hundreds of serials stay folded until the person opens the line.
  const [isOpen, setIsOpen] = useState(false);
  const count = (key: "enteredCount" | "matchedCount" | "newCount") =>
    line.splits.reduce((sum, split) => sum + split[key], 0);
  const entered = count("enteredCount");
  const matched = count("matchedCount");
  const added = count("newCount");
  const toReceive = line.proposedQuantity;
  const stayOpen = line.remainingOpen;
  const current = line.currentQuantity;
  const empty = line.splits.reduce(
    (sum, split) => sum + split.emptyIndexes.length,
    0
  );
  const already = entered + matched;

  return (
    <div className="border-b p-3 last:border-none">
      <button
        type="button"
        className="flex w-full items-start gap-2 text-left"
        aria-expanded={isOpen}
        aria-label={t`Serials for ${line.partNumber}`}
        onClick={() => setIsOpen((open) => !open)}
      >
        {isOpen ? (
          <LuChevronDown className="mt-1" />
        ) : (
          <LuChevronRight className="mt-1" />
        )}
        <VStack spacing={1} className="flex-1">
          <span className="font-medium">{line.partNumber}</span>
          <span className="flex flex-wrap gap-x-2 text-sm tabular-nums">
            <span>
              {already > 0 ? (
                <Trans>
                  {already} already entered + {added} new = {toReceive} to
                  receive
                </Trans>
              ) : (
                <Trans>{toReceive} to receive</Trans>
              )}
            </span>
            <span aria-hidden>·</span>
            <span>
              <Trans>{stayOpen} will stay open</Trans>
            </span>
          </span>
          {current !== toReceive && (
            <span className="text-xs text-muted-foreground tabular-nums">
              <Trans>
                Received on the draft: {current} now, {toReceive} after applying
              </Trans>
            </span>
          )}
          {matched > 0 && (
            <span className="text-xs text-muted-foreground">
              <Plural
                value={matched}
                one="# serial in the file is already on this receipt"
                other="# serials in the file are already on this receipt"
              />
            </span>
          )}
          {empty > 0 && (
            <span className="text-xs text-destructive">
              <Plural
                value={empty}
                one="# box still to fill before posting"
                other="# boxes still to fill before posting"
              />
            </span>
          )}
        </VStack>
      </button>
      {isOpen && (
        <div className="mt-2 max-h-72 overflow-auto pl-6">
          {line.splits.map((split) => (
            <table key={split.receiptLineId} className="w-full text-sm">
              <tbody>
                {split.units.map((unit) => (
                  <tr key={`${split.receiptLineId}-${unit.index}`}>
                    <td className="w-12 py-0.5 text-muted-foreground tabular-nums">
                      {unit.index + 1}
                    </td>
                    <td className="py-0.5">{unit.serialNumber}</td>
                    <td className="py-0.5 text-muted-foreground">
                      {unit.expirationDate
                        ? formatDate(unit.expirationDate)
                        : null}
                    </td>
                    <td className="py-0.5 text-right">
                      {unit.origin === "new" ? (
                        <Badge variant="green">
                          <Trans>New</Trans>
                        </Badge>
                      ) : unit.origin === "matched" ? (
                        <Badge variant="secondary">
                          <Trans>In file, already entered</Trans>
                        </Badge>
                      ) : (
                        <Badge variant="outline">
                          <Trans>Entered</Trans>
                        </Badge>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Calls `onShown` once the receipt's lines show what Apply wrote: each line's
 * received quantity and every previewed serial in its box with its date.
 * Success is reported from the refreshed receipt, not from the answer alone.
 * Past a while it reports `isLate`; `readAgain` reads the receipt again.
 */
function useAppliedOnReceipt(
  receiptId: string,
  applied: {
    lines: { receiptLineId: string; receivedQuantity: number }[];
    preview: ReceiptSerialImportPreview;
  } | null,
  onShown: () => void
) {
  const routeData = useRouteData<{
    receiptLines: ReceiptLine[];
    receiptLineTracking: ItemTracking[];
  }>(path.to.receipt(receiptId));
  const revalidator = useRevalidator();
  const latest = useRef(onShown);
  latest.current = onShown;
  const [isLate, setIsLate] = useState(false);

  const shown = useMemo(() => {
    if (!applied || !routeData) return false;
    const quantities = new Map(
      routeData.receiptLines.map((line) => [
        line.id,
        Number(line.receivedQuantity ?? 0)
      ])
    );
    if (
      applied.lines.some(
        (line) => quantities.get(line.receiptLineId) !== line.receivedQuantity
      )
    ) {
      return false;
    }
    if (applied.preview.status !== "ready") return true;
    const boxes = indexReceiptTracking(routeData.receiptLineTracking);
    return applied.preview.lines.every((line) =>
      line.splits.every((split) =>
        split.units.every((unit) => {
          const held = boxes.get(split.receiptLineId)?.get(unit.index);
          return (
            held?.readableId === unit.serialNumber &&
            (held.expirationDate ?? null) === unit.expirationDate
          );
        })
      )
    );
  }, [applied, routeData]);

  useEffect(() => {
    if (!applied) return;
    if (shown) {
      latest.current();
      return;
    }
    const timer = setTimeout(() => setIsLate(true), REFRESH_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [applied, shown]);

  return {
    isLate: isLate && !shown,
    isReading: revalidator.state !== "idle",
    readAgain: () => {
      void revalidator.revalidate();
    }
  };
}
