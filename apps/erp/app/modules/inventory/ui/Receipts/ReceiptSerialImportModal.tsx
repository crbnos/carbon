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
  Spinner,
  toast,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  VStack
} from "@carbon/react";
import { plural } from "@lingui/core/macro";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  LuChevronDown,
  LuChevronRight,
  LuCircleAlert,
  LuInfo
} from "react-icons/lu";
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

function canPreviewImport({
  mapping,
  ambiguous
}: ReturnType<typeof matchReceiptSerialImportHeaders>) {
  return (
    !!mapping.partNumber && !!mapping.serialNumber && ambiguous.length === 0
  );
}

function importForm(
  intent: "preview" | "apply",
  filePath: string,
  columns: Mapping
) {
  const form = new FormData();
  form.append("intent", intent);
  form.append("filePath", filePath);
  form.append("partNumber", columns.partNumber ?? "");
  form.append("serialNumber", columns.serialNumber ?? "");
  if (columns.expirationDate)
    form.append("expirationDate", columns.expirationDate);
  return form;
}

// Cancel can close the wizard while the receipt is still saving. Invalidate
// the pending preview before it can submit from a discarded wizard.
function usePreviewRequest() {
  const requested = useRef<string | null>(null);
  useEffect(
    () => () => {
      requested.current = null;
    },
    []
  );
  return requested;
}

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
  const receipt = useRouteData<{ receiptLines: ReceiptLine[] }>(
    path.to.receipt(receiptId)
  );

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
  const [preparing, setPreparing] = useState(false);
  const [review, setReview] = useState<Review | null>(null);
  const [applied, setApplied] = useState<{
    lines: { receiptLineId: string; receivedQuantity: number }[];
    preview: ReceiptSerialImportPreview;
    added: number;
  } | null>(null);

  // A preview answers for the upload and mapping it was asked for; one that
  // lands after the person replaced the file or changed a column is dropped.
  const requested = usePreviewRequest();
  const previewFetcher = useAction<{
    data: ReceiptSerialImportPreview | null;
  }>({
    onSettled: () => setPreparing(false),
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
        added: outcome.status === "applied" ? outcome.staged : 0
      });
    }
  });
  const reviewKeyRef = useRef(reviewKey);
  reviewKeyRef.current = reviewKey;

  const shownReview = review?.key === reviewKey ? review : null;
  const isBusy =
    preparing ||
    previewFetcher.state !== "idle" ||
    applyFetcher.state !== "idle" ||
    applied !== null;

  const requestPreview = async (uploadPath: string, fields: Mapping) => {
    const key = JSON.stringify([uploadPath, fields]);
    requested.current = key;
    // The preview reads the draft as the server has it: wait for the serials,
    // quantities and properties still saving, and stop on any that failed.
    setPreparing(true);
    const settled = (await saves?.settle(SAVES_TIMEOUT_MS)) ?? {
      problems: [],
      timedOut: false
    };
    if (requested.current !== key) return;
    if (settled.timedOut || settled.problems.length > 0) {
      setPreparing(false);
      setUnresolved(
        settled.timedOut
          ? [...settled.problems, t`Changes to the receipt are still saving.`]
          : settled.problems
      );
      return;
    }
    setUnresolved(null);
    previewFetcher.submit(importForm("preview", uploadPath, fields), {
      method: "post",
      action: path.to.receiptSerialImport(receiptId)
    });
  };

  const apply = () => {
    if (!filePath || shownReview?.preview.status !== "ready") return;
    const form = importForm("apply", filePath, columns);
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
    const added = applied?.added ?? 0;
    toast.success(
      added === 0
        ? t`These serial numbers are already on your draft.`
        : t`${plural(added, {
            one: "# serial number added to your draft.",
            other: "# serial numbers added to your draft."
          })}`,
      {
        description: t`Review the receipt and select Post when you're ready to receive these units into inventory.`
      }
    );
    onDone();
  });

  const csv = {
    file,
    fileColumns,
    firstRows,
    filePath,
    setFile,
    setFileColumns,
    // Match parseCsvLines for display only. The original file still supplies
    // the physical line numbers for validation.
    setFirstRows: (rows: Record<string, string>[] | null) =>
      setFirstRows(
        rows?.filter((row) =>
          Object.values(row).some((value) =>
            Array.isArray(value)
              ? value.some((cell) => cell.trim())
              : value.trim()
          )
        ) ?? null
      ),
    setFilePath
  };

  if (!fileColumns || !filePath) {
    return (
      <ImportCsvContext.Provider value={csv}>
        <UploadCSV
          minRows={1}
          title={t`Import supplier serial numbers`}
          instructions={
            <VStack spacing={1} className="mb-4 text-sm">
              <ModalDescription className="text-foreground max-md:text-sm">
                <Trans>
                  Use one row per serialized unit with the PO part number and
                  serial number.
                </Trans>
              </ModalDescription>
              <p className="text-muted-foreground">
                <Trans>Keep leading zeros. No quantity column needed.</Trans>
              </p>
            </VStack>
          }
          renderFooter={(downloadButton) => (
            <ModalFooter className="sm:justify-between max-md:[&_button]:flex-auto! max-md:[&_button]:whitespace-normal max-md:[&_button]:h-auto max-md:[&_button]:min-h-11">
              {downloadButton}
              <Button variant="secondary" onClick={onDone}>
                <Trans>Cancel</Trans>
              </Button>
            </ModalFooter>
          )}
          onUploaded={(uploadPath, headers) => {
            // Only an upload can advance automatically. Editing a match always
            // leaves the receiver in control of when to preview again.
            const next = matchReceiptSerialImportHeaders(headers, mapping);
            if (canPreviewImport(next)) {
              void requestPreview(uploadPath, next.mapping);
            }
          }}
          validateColumns={(fields) =>
            new Set(fields.filter(Boolean)).size < 2
              ? t`Use separate columns for part numbers and serial numbers.`
              : null
          }
          template={{
            fileName: "receipt-serial-numbers.csv",
            headers: ["Part Number", "Serial Number", "Expiration Date"]
          }}
        />
      </ImportCsvContext.Provider>
    );
  }

  const canPreview = canPreviewImport(matched);
  const missingField = !columns.partNumber
    ? t`Part Number`
    : !columns.serialNumber
      ? t`Serial Number`
      : t`Expiration Date`;
  const preview = shownReview?.preview;
  const ready = preview?.status === "ready";
  const mappingFields = (
    <ColumnMapping
      columns={fileColumns}
      rows={firstRows ?? []}
      mapping={columns}
      ambiguous={matched.ambiguous}
      isDisabled={isBusy}
      onChange={(field, header) => {
        setReview(null);
        setMapping({ ...columns, [field]: header });
      }}
    />
  );

  return (
    <>
      <ModalHeader>
        <ModalTitle className="max-md:whitespace-normal">
          {preparing || preview ? (
            <Trans>Review receipt</Trans>
          ) : (
            <Trans>Match columns</Trans>
          )}
        </ModalTitle>
        <ModalDescription className="max-w-full truncate">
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
          {preparing ? (
            <div role="status" className="flex items-center gap-2 text-sm">
              <Spinner />
              <Trans>Preparing preview…</Trans>
            </div>
          ) : preview ? (
            <details className="w-full text-sm">
              <summary className="cursor-pointer text-muted-foreground">
                <Trans>Matched columns</Trans>
              </summary>
              <div className="mt-3">{mappingFields}</div>
            </details>
          ) : (
            mappingFields
          )}
          {!canPreview && (
            <p role="status" className="text-sm">
              {!columns.partNumber && !columns.serialNumber ? (
                <Trans>Match Part Number and Serial Number to preview.</Trans>
              ) : (
                <Trans>Match {missingField} to preview.</Trans>
              )}
            </p>
          )}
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
              receiptLines={receipt?.receiptLines ?? []}
              canEditQuantities={canEditQuantities}
            />
          )}
        </VStack>
      </ModalBody>
      <ModalFooter className="flex-wrap max-md:[&_button]:whitespace-normal max-md:[&_button]:h-auto max-md:[&_button]:min-h-11 max-md:[&_button]:flex-auto! max-md:[&_button]:px-2">
        {!applied && !preparing && (
          <p className="w-full text-sm text-muted-foreground max-md:flex-none! max-md:text-xs">
            {ready ? (
              <Trans>
                Applying saves these serial numbers and received quantities to
                your draft. Inventory will update when you post the receipt.
              </Trans>
            ) : (
              <Trans>Preview and Cancel leave your draft unchanged.</Trans>
            )}
          </p>
        )}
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
        {applied || preparing ? null : preview?.status === "ready" ? (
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
            isDisabled={isBusy || !canPreview}
            onClick={() => requestPreview(filePath, columns)}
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
  rows,
  mapping,
  ambiguous,
  isDisabled,
  onChange
}: {
  columns: string[];
  rows: Record<string, string>[];
  mapping: Mapping;
  ambiguous: ReceiptSerialImportField[];
  isDisabled: boolean;
  onChange: (field: ReceiptSerialImportField, header: string | null) => void;
}) {
  const { t } = useLingui();
  const id = useId();
  const mode = t`Entered At Receipt`;
  const labels: Record<ReceiptSerialImportField, string> = {
    partNumber: t`Part Number`,
    serialNumber: t`Serial Number`,
    expirationDate: t`Expiration Date`
  };
  const help: Record<ReceiptSerialImportField, string> = {
    partNumber: t`Select the column containing the Carbon part number shown on your purchase order.`,
    serialNumber: t`Select the column containing each unit's unique serial number. Preserve leading zeros.`,
    expirationDate: t`Required for parts configured as ${mode}. Use YYYY-MM-DD, for example 2027-06-30.`
  };
  const headers = [...new Set(columns.map((c) => c.trim()).filter(Boolean))];
  return (
    <div className="grid w-full min-w-0 grid-cols-1 gap-3 md:grid-cols-3">
      <p className="col-span-full text-sm">
        <Trans>Choose which column Carbon should read for each field.</Trans>
      </p>
      <div className="hidden text-xs font-medium text-muted-foreground md:col-span-full md:grid md:grid-cols-subgrid">
        <span>
          <Trans>Carbon field</Trans>
        </span>
        <span>
          <Trans>CSV column</Trans>
        </span>
        <span>
          <Trans>Sample values</Trans>
        </span>
      </div>
      {RECEIPT_SERIAL_IMPORT_FIELDS.map((field) => {
        const header = mapping[field];
        const required = field !== "expirationDate";
        const fieldId = `${id}-${field}`;
        return (
          <div
            key={field}
            className="col-span-full grid min-w-0 grid-cols-1 gap-y-1 md:grid-cols-subgrid md:items-center"
          >
            <div className="flex flex-wrap items-center gap-1 text-sm">
              <label htmlFor={fieldId} className="font-medium">
                {labels[field]}
              </label>
              <Tooltip>
                <TooltipTrigger
                  type="button"
                  aria-label={labels[field]}
                  className="rounded-sm p-1 text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <LuInfo className="size-4" aria-hidden />
                </TooltipTrigger>
                <TooltipContent elevated>{help[field]}</TooltipContent>
              </Tooltip>
              {required && (
                <span className="text-xs text-muted-foreground">
                  <Trans>Required</Trans>
                </span>
              )}
            </div>
            <div className="min-w-0">
              <Select
                required={required}
                disabled={isDisabled}
                value={header === null ? NO_COLUMN : (header ?? "")}
                onValueChange={(value) =>
                  onChange(field, value === NO_COLUMN ? null : value)
                }
              >
                <SelectTrigger
                  id={fieldId}
                  className="max-md:h-auto max-md:min-h-11 max-md:text-left"
                  aria-label={labels[field]}
                  aria-describedby={required ? undefined : `${id}-date`}
                >
                  <SelectValue placeholder={t`Choose a column`} />
                </SelectTrigger>
                <SelectContent
                  aria-label={labels[field]}
                  className="max-w-[min(24rem,90vw)]"
                >
                  {field === "expirationDate" && (
                    <SelectItem value={NO_COLUMN}>{t`None`}</SelectItem>
                  )}
                  {headers.map((header) => (
                    <SelectItem key={header} value={header}>
                      <span className="max-md:block max-md:whitespace-normal [overflow-wrap:anywhere]">
                        {header}
                      </span>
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
            {header && <ColumnSamples header={header} rows={rows} />}
          </div>
        );
      })}
      <p
        id={`${id}-date`}
        className="text-sm text-muted-foreground md:col-span-3"
      >
        <Trans>
          For new units with shelf life set to {mode}, include Expiration Date
          in YYYY-MM-DD format. Leave it blank for other parts.
        </Trans>
      </p>
    </div>
  );
}

function ColumnSamples({
  header,
  rows
}: {
  header: string;
  rows: Record<string, string>[];
}) {
  const { t } = useLingui();
  const samples = useMemo(() => {
    const values = new Set<string>();
    for (const row of rows) {
      const value = Object.hasOwn(row, header) ? row[header] : "";
      values.add(typeof value === "string" && value.trim() ? value : "");
      if (values.size === 3) break;
    }
    return [...values];
  }, [header, rows]);
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1 max-md:mt-1">
      <span className="text-xs text-muted-foreground md:hidden">
        <Trans>Sample values</Trans>
      </span>
      <ul
        aria-label={t`Sample values`}
        className="flex min-w-0 flex-wrap gap-1"
      >
        {samples.map((value) => (
          <li
            key={value}
            className="max-w-full max-h-20 overflow-auto rounded bg-muted px-1.5 py-0.5 text-xs tabular-nums whitespace-pre-wrap [overflow-wrap:anywhere]"
          >
            {value || (
              <span className="text-muted-foreground">
                <Trans>Empty</Trans>
              </span>
            )}
          </li>
        ))}
      </ul>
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
          <Trans>No changes were made</Trans>
        </AlertTitle>
        <AlertDescription>
          <Plural
            value={issueCount}
            one="Correct the problem below and upload the complete file again."
            other="Correct the # problems below and upload the complete file again."
          />
        </AlertDescription>
      </Alert>
      <div className="max-h-80 w-full overflow-auto rounded-md border">
        <table className="w-full table-fixed text-sm [overflow-wrap:anywhere]">
          <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
            <tr>
              <th className="w-16 px-3 py-2">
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
  receiptLines,
  canEditQuantities
}: {
  preview: Extract<ReceiptSerialImportPreview, { status: "ready" }>;
  receiptLines: ReceiptLine[];
  canEditQuantities: boolean;
}) {
  const { t } = useLingui();
  // Use the receipt's displayed order, not the subset or order in the file.
  const descriptions = new Map(
    receiptLines.map(({ id, description }) => [id, description])
  );
  const labels = new Map(
    receiptLines.map(({ id }, index) => {
      const lineNumber = index + 1;
      return [id, t`Receipt line ${lineNumber}`] as const;
    })
  );
  return (
    <VStack spacing={3} className="[overflow-wrap:anywhere]">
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
          <ProposalLine
            key={line.purchaseOrderLineId}
            line={line}
            description={descriptions.get(line.splits[0]?.receiptLineId)}
            labels={labels}
          />
        ))}
      </div>
      {preview.alsoPosting.length > 0 && (
        <div className="w-full rounded-md border p-3 text-sm">
          <span className="text-xs text-muted-foreground">
            <Trans>These lines will also post with this receipt</Trans>
          </span>
          <ul className="mt-1">
            {preview.alsoPosting.map((other) =>
              other.type === "line" ? (
                <li key={other.receiptLineId}>
                  {labels.get(other.receiptLineId)} · {other.partNumber}:{" "}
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

function ProposalLine({
  line,
  description,
  labels
}: {
  line: ReceiptSerialImportLine;
  description?: string;
  labels: Map<string, string>;
}) {
  const { t } = useLingui();
  const summaryId = useId();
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
  const total = already + added;
  const partNumber = line.partNumber;
  const lineLabels =
    labels.size > 1
      ? line.splits
          .map((split) => labels.get(split.receiptLineId))
          .filter(Boolean)
          .join(", ")
      : "";

  return (
    <div className="border-b p-3 last:border-none">
      <button
        type="button"
        className="flex w-full cursor-pointer items-start gap-2 text-left"
        aria-expanded={isOpen}
        aria-label={t`Serials for ${partNumber}`}
        aria-describedby={summaryId}
        onClick={() => setIsOpen((open) => !open)}
      >
        {isOpen ? (
          <LuChevronDown className="mt-1" />
        ) : (
          <LuChevronRight className="mt-1" />
        )}
        <VStack id={summaryId} spacing={1} className="min-w-0 flex-1">
          <span className="font-medium">
            {partNumber}
            {description && description !== partNumber && (
              <span className="font-normal text-muted-foreground">
                {" "}
                · {description}
              </span>
            )}
          </span>
          {lineLabels && (
            <span className="text-xs text-muted-foreground">{lineLabels}</span>
          )}
          <span className="flex flex-wrap gap-x-2 text-sm tabular-nums">
            <span className="font-medium">
              {already > 0 && total === toReceive ? (
                <Trans>
                  {already} already entered + {added} new = {toReceive} to
                  receive
                </Trans>
              ) : (
                <Trans>{toReceive} to receive</Trans>
              )}
            </span>
            <span className="text-muted-foreground">
              <span aria-hidden>· </span>
              <span>
                <Trans>{stayOpen} will stay open</Trans>
              </span>
            </span>
          </span>
          {total !== toReceive && (
            <span className="text-sm tabular-nums">
              <Plural
                value={total}
                one="# serial number entered"
                other="# serial numbers entered"
              />
              {" · "}
              <Trans>
                {already} previously entered · {added} new
              </Trans>
            </span>
          )}
          {current > 0 && current !== toReceive && (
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
            <span className="flex items-center gap-1 text-sm font-medium text-destructive">
              <LuCircleAlert className="size-4 shrink-0" aria-hidden />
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
        <div className="mt-2 max-h-72 overflow-auto md:pl-6">
          {line.splits.map(
            ({ receiptLineId, proposedQuantity: toReceive, units }) => (
              <table key={receiptLineId} className="w-full table-fixed text-sm">
                {line.splits.length > 1 && (
                  <caption className="py-2 text-left font-medium">
                    {labels.get(receiptLineId)} ·{" "}
                    <Trans>{toReceive} to receive</Trans>
                  </caption>
                )}
                <tbody>
                  {units.map((unit) => (
                    <tr key={unit.index}>
                      <td className="w-9 py-0.5 text-muted-foreground tabular-nums">
                        {unit.index + 1}
                      </td>
                      <td className="py-0.5 pr-1">{unit.serialNumber}</td>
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
                          <Badge
                            variant="secondary"
                            className="whitespace-normal"
                          >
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
            )
          )}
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
