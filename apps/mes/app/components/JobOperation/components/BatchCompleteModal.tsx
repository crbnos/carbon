// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  Hidden,
  Submit,
  useField,
  useFormContext,
  ValidatedForm
} from "@carbon/form";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  cn,
  Modal,
  ModalBody,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { type RefObject, useEffect, useRef, useState } from "react";
import { LuLayers, LuTriangleAlert } from "react-icons/lu";
import type { useFetcher } from "react-router";
import type { z } from "zod";
import { completeJobOperationBatchValidator } from "#/services/models";
import type { JobOperationBatch } from "#/services/operations.service";
import { decimalInput } from "#/utils/display";
import { path } from "#/utils/path";
import { ScrapApprovalStep, useScrapApproval } from "./ScrapApproval";

// Spreadsheet-style numeric cell — a bare input (no react-aria stepper arrows),
// full-cell, right-aligned monospace numerals, focus ring inset so it never
// breaks the grid lines. Mirrors the MES inspection matrix.
const cellInputClass =
  "block h-full min-h-12 w-full bg-transparent px-3 text-right font-mono text-base tabular-nums outline-none transition-colors focus:ring-2 focus:ring-inset focus:ring-ring disabled:cursor-not-allowed disabled:opacity-40";

const toNumber = (value: string) => Number(value) || 0;

// A spreadsheet cell wired to the ValidatedForm: it stays visually controlled by
// the parent's local string state, but reads its validation error from the form
// (keyed by the same `name` the zod path serializes to) so a bad quantity gets a
// destructive ring + aria-invalid instead of failing silently on submit.
function CellInput({
  name,
  value,
  ariaLabel,
  onChange
}: {
  name: string;
  value: string;
  ariaLabel: string;
  onChange: (value: string) => void;
}) {
  const { error } = useField(name);
  return (
    <input
      type="text"
      inputMode="decimal"
      name={name}
      aria-label={ariaLabel}
      aria-invalid={error ? true : undefined}
      value={value}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => onChange(e.target.value)}
      className={cn(
        cellInputClass,
        error && "ring-2 ring-inset ring-destructive"
      )}
    />
  );
}

// One line under the table when any member quantity failed validation — the grid
// cells only ring, so this names that something needs fixing.
function BatchErrorSummary() {
  const { fieldErrors } = useFormContext() as {
    fieldErrors?: Record<string, string>;
  };
  const hasMemberError = Object.keys(fieldErrors ?? {}).some((key) =>
    key.startsWith("members")
  );
  if (!hasMemberError) return null;
  return (
    <p role="alert" className="mt-2 text-sm text-destructive">
      <Trans>Fix the highlighted quantities before completing.</Trans>
    </p>
  );
}

/**
 * The batch completion form, opened from the batched operation view. Posts to
 * batch.$batchId.complete (the same action the retired batch page used), which
 * runs the batch-operations posting: slice the shared timers per member,
 * record quantities, flip members Done + batch Completed. A phase-2 failure
 * leaves the batch Completing and re-submitting resumes without double effects.
 */
export function BatchCompleteModal({
  batch,
  isCompleting,
  fetcher,
  returnFocusRef,
  open = true,
  onClose
}: {
  batch: JobOperationBatch;
  isCompleting: boolean;
  fetcher: ReturnType<typeof useFetcher>;
  // Where focus goes on close when the control that opened the modal is gone
  // (an item in a sheet that closed as the modal opened).
  returnFocusRef?: RefObject<HTMLElement | null>;
  open?: boolean;
  onClose: () => void;
}) {
  const { t } = useLingui();
  // The modal opens from state, not a DialogTrigger, so Radix has no trigger
  // to return focus to and it falls to <body>. Remember the opener instead.
  const [opener] = useState(() =>
    typeof document === "undefined"
      ? null
      : (document.activeElement as HTMLElement | null)
  );
  const members = batch.operations ?? [];
  // Any member producing a batch-tracked item gets a batch-number column; its
  // WIP entity is finalized as the produced lot at completion.
  const anyTracked = members.some((m) => m.requiresBatchTracking);
  // A merged batch states its one lot in a banner; split lots show per row.
  const showLotColumn = anyTracked && !batch.mergeOutput;

  const initialValues = {
    batchId: batch.id as string,
    members: members.map((m) => ({
      jobOperationId: m.id,
      // Pre-fill with the operation quantity less any already completed (spec).
      quantity: Math.max(
        0,
        (m.operationQuantity ?? 0) - (m.quantityComplete ?? 0)
      ),
      scrapQuantity: 0
    }))
  } satisfies z.infer<typeof completeJobOperationBatchValidator>;

  // Controlled per-member quantities as strings (empty while typing): react-aria
  // would add stepper chrome, so the grid uses bare inputs and drives them here.
  // A member left at 0 quantity AND 0 scrap is "not in this run" — it detaches
  // back to the schedule un-run instead of being marked Done (no explicit toggle;
  // just leave the row at 0).
  const [rows, setRows] = useState(
    initialValues.members.map((m) => ({
      quantity: String(m.quantity),
      scrapQuantity: String(m.scrapQuantity)
    }))
  );
  const setRow = (i: number, key: "quantity" | "scrapQuantity", v: string) => {
    setRows((prev) =>
      prev.map((r, idx) => (idx === i ? { ...r, [key]: decimalInput(v) } : r))
    );
    // A changed scrap quantity is a new value for the approver to see.
    if (key === "scrapQuantity") approval.reset();
  };

  const isExcludedRow = (i: number) =>
    toNumber(rows[i]?.quantity ?? "0") === 0 &&
    toNumber(rows[i]?.scrapQuantity ?? "0") === 0;
  const allExcluded = rows.every(
    (r) => toNumber(r.quantity) === 0 && toNumber(r.scrapQuantity) === 0
  );
  const anyScrap = rows.some((r) => toNumber(r.scrapQuantity) > 0);

  // A scrap approval rule answers a completion with scrap with the approvers;
  // the grid stays open for the approver's PIN and the same form is sent
  // again. The fetcher lives in JobOperation and outlives this modal, so an
  // answer from before it opened is not read.
  const approval = useScrapApproval();
  const { settle } = approval;
  const settledData = useRef<unknown>(fetcher.data);
  useEffect(() => {
    if (fetcher.state !== "idle" || fetcher.data === settledData.current) {
      return;
    }
    settledData.current = fetcher.data;
    settle(fetcher.data);
  }, [fetcher.state, fetcher.data, settle]);

  // Lot identity was planned when the batch was created — the floor only
  // reads it. A merged batch has one lot for everything; otherwise each
  // batch-tracked member carries its own number (its WIP entity's readableId).
  const producesLot = (i: number) => {
    const m = members[i];
    return Boolean(
      m?.requiresBatchTracking &&
      m?.trackedEntityId &&
      toNumber(rows[i]?.quantity ?? "0") > 0
    );
  };
  const merged = Boolean(batch.mergeOutput && batch.outputLotNumber);
  const unplanned = merged
    ? []
    : members.filter((m, i) => producesLot(i) && !m.batchNumber?.trim());

  return (
    <Modal
      open={open}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <ModalContent
        size="large"
        withCloseButton={false}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          const target =
            opener?.isConnected && opener !== document.body
              ? opener
              : returnFocusRef?.current;
          target?.focus();
        }}
      >
        <ModalHeader>
          <ModalTitle>
            <Trans>Complete Batch</Trans>
          </ModalTitle>
          <ModalDescription>
            <Trans>
              Time and cost split across jobs proportionally to quantity.
            </Trans>
          </ModalDescription>
        </ModalHeader>
        <ValidatedForm
          method="post"
          action={path.to.batchComplete(batch.id as string)}
          validator={completeJobOperationBatchValidator}
          defaultValues={initialValues}
          fetcher={fetcher}
        >
          <ModalBody>
            <Hidden name="batchId" value={batch.id as string} />
            {merged && (
              <Alert variant="success" className="mb-4">
                <LuLayers />
                <AlertTitle>
                  <Trans>
                    All output goes to lot{" "}
                    <span className="font-mono">{batch.outputLotNumber}</span>
                  </Trans>
                </AlertTitle>
                <AlertDescription>
                  <Trans>Set when the batch was planned.</Trans>
                </AlertDescription>
              </Alert>
            )}
            {unplanned.length > 0 && (
              <Alert variant="warning" className="mb-4">
                <LuTriangleAlert />
                <AlertTitle>
                  <Trans>Lot numbers missing</Trans>
                </AlertTitle>
                <AlertDescription>
                  <Trans>
                    {unplanned
                      .map(
                        (m) =>
                          (m.job as { jobId?: string | null } | null)?.jobId
                      )
                      .filter(Boolean)
                      .join(", ")}{" "}
                    has no lot number. Set it on the batch or job in Carbon,
                    then complete.
                  </Trans>
                </AlertDescription>
              </Alert>
            )}
            <div className="overflow-hidden rounded-lg border border-border bg-card">
              <table className="w-full border-separate border-spacing-0 text-sm">
                <thead>
                  <tr>
                    <th className="border-b border-r border-border px-3 py-2 text-left font-medium text-muted-foreground">
                      <Trans>Job</Trans>
                    </th>
                    <th className="w-[140px] border-b border-r border-border px-3 py-2 text-right font-medium text-muted-foreground">
                      <Trans>Quantity</Trans>
                    </th>
                    <th
                      className={cn(
                        "w-[140px] border-b border-border px-3 py-2 text-right font-medium text-muted-foreground",
                        showLotColumn && "border-r"
                      )}
                    >
                      <Trans>Scrap</Trans>
                    </th>
                    {showLotColumn && (
                      <th className="w-[180px] border-b border-border px-3 py-2 text-left font-medium text-muted-foreground">
                        <Trans>Lot</Trans>
                      </th>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {members.map((m, i) => {
                    const isExcluded = isExcludedRow(i);
                    const isLast = i === members.length - 1;
                    return (
                      <tr key={m.id} className={cn(isExcluded && "opacity-50")}>
                        <td
                          className={cn(
                            "border-r border-border px-3 py-2 align-middle font-medium tabular-nums",
                            !isLast && "border-b"
                          )}
                        >
                          {(m.job as { jobId?: string | null } | null)?.jobId}
                          <Hidden
                            name={`members[${i}].jobOperationId`}
                            value={m.id}
                          />
                          <Hidden
                            name={`members[${i}].excluded`}
                            value={isExcluded ? "true" : ""}
                          />
                          {m.requiresBatchTracking && m.trackedEntityId && (
                            <Hidden
                              name={`members[${i}].trackedEntityId`}
                              value={m.trackedEntityId}
                            />
                          )}
                        </td>
                        <td
                          className={cn(
                            "border-r border-border p-0 align-middle",
                            !isLast && "border-b"
                          )}
                        >
                          <CellInput
                            name={`members[${i}].quantity`}
                            ariaLabel={t`Quantity`}
                            value={rows[i]?.quantity ?? ""}
                            onChange={(v) => setRow(i, "quantity", v)}
                          />
                        </td>
                        <td
                          className={cn(
                            "border-border p-0 align-middle",
                            showLotColumn && "border-r",
                            !isLast && "border-b"
                          )}
                        >
                          <CellInput
                            name={`members[${i}].scrapQuantity`}
                            ariaLabel={t`Scrap`}
                            value={rows[i]?.scrapQuantity ?? ""}
                            onChange={(v) => setRow(i, "scrapQuantity", v)}
                          />
                        </td>
                        {showLotColumn && (
                          <td
                            className={cn(
                              "border-border px-3 py-2 align-middle font-mono",
                              !isLast && "border-b",
                              !m.batchNumber?.trim() && "text-muted-foreground"
                            )}
                          >
                            {m.requiresBatchTracking && m.trackedEntityId
                              ? m.batchNumber?.trim() || "—"
                              : null}
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <BatchErrorSummary />
            {anyScrap && (
              <div className="mt-4">
                <ScrapApprovalStep
                  approval={approval}
                  isSubmitting={fetcher.state !== "idle"}
                />
              </div>
            )}
            <p className="mt-3 text-pretty text-xs text-muted-foreground">
              <Trans>
                Leave an operation at 0 to skip it — it returns to the schedule
                un-run with no time or quantity recorded.
              </Trans>
            </p>
          </ModalBody>
          <ModalFooter>
            <Submit
              size="lg"
              isDisabled={
                allExcluded ||
                unplanned.length > 0 ||
                (anyScrap && approval.isIncomplete)
              }
            >
              {/* While the submit is in flight the realtime revalidation sees the
                  batch pass through Completing — don't flip the label mid-run;
                  "Retry" is only true once we are idle and still parked there. */}
              {fetcher.state === "idle" && isCompleting
                ? t`Retry Completion`
                : anyScrap && approval.prompt
                  ? t`Approve and Complete`
                  : t`Complete Batch`}
            </Submit>
          </ModalFooter>
        </ValidatedForm>
      </ModalContent>
    </Modal>
  );
}
