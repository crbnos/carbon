// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  Hidden,
  NumberControlled,
  TextArea,
  ValidatedForm
} from "@carbon/form";
import { unissuedTrackedMaterials } from "@carbon/lib/production/required-scans";
import { useAction } from "@carbon/query";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Checkbox,
  Modal,
  ModalBody,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  Switch,
  VStack
} from "@carbon/react";
import { getTestId } from "@carbon/testing";
import { Trans, useLingui } from "@lingui/react/macro";
import { useNumberFormatter } from "@react-aria/i18n";
import { type RefObject, useId, useRef, useState } from "react";
import { LuTriangleAlert } from "react-icons/lu";
import { useNavigate } from "react-router";
import { usePartialIdTagPageHold } from "#/components/JobOperation/hooks/usePartialIdTagPageHold";
import { usePartialIdTagSave } from "#/components/JobOperation/hooks/usePartialIdTagSave";
import {
  finishValidator,
  nonScrapQuantityValidator,
  scrapQuantityValidator
} from "#/services/models";
import type {
  JobMaterial,
  OperationWithDetails,
  ProductionEvent,
  ProductionQuantity
} from "#/services/types";
import { OriginInput } from "#/utils/origin";
import {
  afterLog,
  holdsPageAfterLog,
  linesMatch,
  mayCloseLogDialog,
  type PrinterPlace
} from "#/utils/partialIdTags";
import { path } from "#/utils/path";
import { PartialIdTagFields, usePartialIdTagDraft } from "./PartialIdTagFields";
import { PartialIdTagsOutcome } from "./PartialIdTagsOutcome";
import { ScrapApprovalStep, useScrapApproval } from "./ScrapApproval";
import ScrapReason from "./ScrapReason";

// Fractional quantities for weight/length UoMs, capped at the 2 decimals
// jobOperation.quantityComplete/Scrapped/Reworked store.
const QUANTITY_FORMAT_OPTIONS: Intl.NumberFormatOptions = {
  minimumFractionDigits: 0,
  maximumFractionDigits: 2
};

export function QuantityModal({
  allStepsRecorded = true,
  isFirstOpenOperation = false,
  laborProductionEvent,
  machineProductionEvent,
  materials = [],
  operation,
  parentIsSerial = false,
  parentIsBatch = false,
  requireTrackedMaterialsIssued = false,
  setupProductionEvent,
  trackedEntityId: selectedId,
  trackedEntityReadableId: selectedSerial,
  type,
  partialIdTags,
  returnFocusRef,
  open = true,
  onClose
}: {
  allStepsRecorded?: boolean;
  // The operation is the last of its make method, so it also consumes the
  // tracked materials that have no operation.
  isFirstOpenOperation?: boolean;
  laborProductionEvent: ProductionEvent | undefined;
  machineProductionEvent: ProductionEvent | undefined;
  materials?: JobMaterial[];
  operation: OperationWithDetails;
  parentIsSerial?: boolean;
  parentIsBatch?: boolean;
  // The company refuses completion until the serial and batch materials are
  // scanned in, so the warning becomes a block.
  requireTrackedMaterialsIssued?: boolean;
  setupProductionEvent: ProductionEvent | undefined;
  trackedEntityId?: string;
  // Serial parents: the selected unit's serial number, shown in the scrap
  // confirmation and the completion title so the operator knows which unit it is.
  trackedEntityReadableId?: string;
  type: "scrap" | "rework" | "complete" | "finish";
  /**
   * Set on the Log completed dialog of a screen that can print partial ID
   * tags: the location and work center that pick its printer. Unset, the
   * dialog shows no tags switch.
   */
  partialIdTags?: PrinterPlace;
  // Where focus goes on close when the control that opened the modal is gone
  // (an item in a sheet that closed as the modal opened).
  returnFocusRef?: RefObject<HTMLElement | null>;
  open?: boolean;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const numberFormatter = useNumberFormatter(QUANTITY_FORMAT_OPTIONS);
  // A scrap approval rule answers the first submit with the approvers; the
  // modal stays open for the approver's PIN and the same form is sent again.
  const approval = useScrapApproval();
  // The modal opens from state, not a DialogTrigger, so Radix has no trigger
  // to return focus to and it falls to <body>. Remember the opener instead.
  const [opener] = useState(() =>
    typeof document === "undefined"
      ? null
      : (document.activeElement as HTMLElement | null)
  );
  const navigate = useNavigate();
  // Partial ID tags: the switch, and what the log answered while it was on.
  const canTag =
    type === "complete" && !parentIsSerial && partialIdTags !== undefined;
  const [tagsOn, setTagsOn] = useState(false);
  const tagsSwitchId = useId();
  const [logged, setLogged] = useState<{
    redirectTo: string | null;
    warning: string | null;
  } | null>(null);
  const [logFailure, setLogFailure] = useState<string | null>(null);
  // The second request: only the tags, never the quantity.
  const tagSave = usePartialIdTagSave();
  // Held from a log with tags until its result is shown and closed: a log
  // that finishes the job would otherwise reload the page away from it.
  const pageHold = usePartialIdTagPageHold();
  // A log that failed or answered nothing readable leaves the dialog open: its
  // totals read the operation as it is now, not as it was at submit.
  const reopenLog = () => {
    submitted.current = false;
    setSubmittedBaseline(null);
  };
  // The action's redirect keeps the page the operation was opened from. With
  // the tags switch on, the action answers its result instead and the dialog
  // stays open (`afterLog`).
  const fetcher = useAction<ProductionQuantity>({
    onSettled: (answer) => {
      // A scrap approval rule answers with its approvers: the dialog stays open
      // for the approver's PIN, the quantity editable again, and the same form
      // is sent again.
      if (approval.settle(answer)) {
        pageHold.release();
        reopenLog();
        return;
      }
      if (!submitted.current) return;
      const next = afterLog(answer, { tagsOn: sentWithTags.current });
      if (!holdsPageAfterLog(next)) pageHold.release();
      switch (next.next) {
        case "close":
          onClose();
          return;
        case "saveTags":
          setLogged({ redirectTo: next.redirectTo, warning: next.warning });
          tagSave.saveLog(next.productionQuantityId);
          return;
        case "showFailure":
          reopenLog();
          setLogFailure(next.message);
          return;
        case "stay":
          reopenLog();
          return;
      }
    }
  });
  // With tags on the dialog waits for the log and its tags (`mayCloseLogDialog`).
  // A log that finished the operation opens the next page on Close, as the
  // action's redirect does with the switch off.
  const closeDialog = () => {
    if (
      !mayCloseLogDialog({
        tagsOn: sentWithTags.current,
        logInFlight: submitted.current && logged === null,
        tagsSaving: !tagSave.isSettled()
      })
    ) {
      return;
    }
    pageHold.release();
    if (logged?.redirectTo) navigate(logged.redirectTo);
    onClose();
  };
  // Each opening mounts a new confirmation. Realtime can change the page's
  // selected unit while this one is open, so bind its label and form together.
  const [{ trackedEntityId, trackedEntityReadableId }] = useState(() => ({
    trackedEntityId: selectedId,
    trackedEntityReadableId: selectedSerial
  }));
  const [quantity, setQuantity] = useState(parentIsSerial ? 1 : 0);
  const draft = usePartialIdTagDraft({ total: quantity, place: partialIdTags });
  // The tag lines follow the logged quantity, in the handler that changes it.
  const changeQuantity = (next: number) => {
    setQuantity(next);
    draft.rebuild(next);
  };
  const [confirmedUnissued, setConfirmedUnissued] = useState(false);
  const submitted = useRef(false);
  // What the last log was sent with. Its answer, its hold on the page and the
  // close rule read this, never the switch: the switch may move before the
  // answer, and the action answers as the log was sent.
  const sentWithTags = useRef(false);
  const isSubmitting = fetcher.state !== "idle";
  // `operation` is live-patched via realtime; after submit it already includes what we
  // just logged, so snapshot at submit time — not mount — to avoid double-counting.
  const [submittedBaseline, setSubmittedBaseline] = useState<{
    complete: number;
    reworked: number;
  } | null>(null);

  // Set at submit and cleared when a log is refused: the quantity and tags
  // were taken as the log was sent, so later edits would reach neither.
  const logLocked = logged !== null || submittedBaseline !== null;

  const baseline = submittedBaseline ?? {
    complete: operation.quantityComplete,
    reworked: operation.quantityReworked ?? 0
  };

  const titleMap = {
    scrap: t`Log scrap for ${operation.itemReadableId}`,
    rework: t`Log rework for ${operation.itemReadableId}`,
    complete:
      parentIsSerial && trackedEntityReadableId
        ? t`Log completed for ${trackedEntityReadableId}`
        : t`Log completed for ${operation.itemReadableId}`,
    finish: t`Mark ${operation.itemReadableId} as Done`
  };

  // operationQuantity is Math.ceil'd upstream (recalculate/get-method), so a 1.5-unit
  // job reports 2. Matches how x+/complete.tsx decides willBeFinished.
  const targetQuantity =
    operation.targetQuantity ?? operation.operationQuantity ?? 0;

  const isOperationComplete = baseline.complete >= targetQuantity;

  const descriptionMap = {
    scrap: t`Select a scrap quantity and reason`,
    rework: t`Select a rework quantity`,
    complete: t`Select a completion quantity`,
    finish: t`Are you sure you want to mark this operation as done? This will end all active production events for this operation.`
  };

  const actionMap = {
    scrap: path.to.scrap,
    rework: path.to.rework,
    complete: path.to.complete,
    finish: path.to.finish
  };

  const actionButtonMap = {
    scrap: approval.prompt ? t`Approve and Log Scrap` : t`Log Scrap`,
    rework: t`Log Rework`,
    complete: t`Log Completed`,
    finish: isOperationComplete ? t`Mark as Done` : t`Mark as Done Anyways`
  };

  const validatorMap = {
    scrap: scrapQuantityValidator,
    rework: nonScrapQuantityValidator,
    complete: nonScrapQuantityValidator,
    finish: finishValidator
  };

  const totalPartsAfterCompletion = parentIsSerial
    ? 1
    : baseline.complete + quantity;

  const missing = unissuedTrackedMaterials({
    materials,
    operationId: operation.id,
    jobMakeMethodId: operation.jobMakeMethodId,
    isFirstOpenOperation: requireTrackedMaterialsIssued && isFirstOpenOperation,
    unitsAfterCompletion: totalPartsAfterCompletion
  });
  const hasUnissuedTrackedMaterials = missing.length > 0;
  const blockedByUnissued =
    requireTrackedMaterialsIssued && type === "complete";

  return (
    <Modal
      open={open}
      onOpenChange={(open) => {
        if (!open) {
          closeDialog();
        }
      }}
    >
      <ModalContent
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          const target =
            opener?.isConnected && opener !== document.body
              ? opener
              : returnFocusRef?.current;
          target?.focus();
        }}
      >
        <ValidatedForm
          data-testid={getTestId("form", "operation.quantity")}
          action={actionMap[type]}
          method="post"
          validator={validatorMap[type]}
          defaultValues={{
            // @ts-expect-error
            trackedEntityId:
              parentIsSerial || parentIsBatch ? trackedEntityId : undefined,
            jobOperationId: operation.id,
            quantity: type === "finish" ? undefined : 0,
            setupProductionEventId: setupProductionEvent?.id,
            laborProductionEventId: laborProductionEvent?.id,
            machineProductionEventId: machineProductionEvent?.id
          }}
          fetcher={fetcher}
          onSubmit={() => {
            submitted.current = true;
            sentWithTags.current = tagsOn;
            setLogFailure(null);
            if (tagsOn) {
              tagSave.take({
                body: {
                  jobOperationId: operation.id,
                  // A batch log names its lot; the route checks it is open here.
                  ...(parentIsBatch && trackedEntityId
                    ? { trackedEntityId }
                    : {}),
                  ...(draft.printerRoute
                    ? { printerRouteId: draft.printerRoute.id }
                    : {}),
                  lines: draft.lines.map(({ quantity, remarks }) => ({
                    quantity,
                    remarks
                  }))
                },
                printerName: draft.printerRoute?.name ?? null
              });
              pageHold.hold();
            }
            setSubmittedBaseline({
              complete: operation.quantityComplete,
              reworked: operation.quantityReworked ?? 0
            });
          }}
        >
          <ModalHeader>
            <ModalTitle>{titleMap[type]}</ModalTitle>
            <ModalDescription>{descriptionMap[type]}</ModalDescription>
          </ModalHeader>
          <ModalBody>
            <Hidden name="trackedEntityId" />
            <Hidden
              name="trackingType"
              value={
                parentIsSerial ? "Serial" : parentIsBatch ? "Batch" : undefined
              }
            />
            <Hidden name="jobOperationId" />
            <Hidden name="setupProductionEventId" />
            <Hidden name="laborProductionEventId" />
            <Hidden name="machineProductionEventId" />
            {tagsOn && <Hidden name="returnResult" value="true" />}
            <OriginInput />
            <VStack spacing={2}>
              {logFailure !== null && (
                <Alert variant="destructive">
                  <LuTriangleAlert className="h-4 w-4" />
                  <AlertTitle>
                    <Trans>The quantity is not logged</Trans>
                  </AlertTitle>
                  <AlertDescription>{logFailure}</AlertDescription>
                </Alert>
              )}
              {hasUnissuedTrackedMaterials && blockedByUnissued && (
                <Alert variant="destructive">
                  <LuTriangleAlert className="h-4 w-4" />
                  <AlertTitle>
                    <Trans>Scan in these parts first</Trans>
                  </AlertTitle>
                  <AlertDescription>
                    <ul className="flex flex-col gap-1">
                      {missing.map((material) => {
                        const issued = numberFormatter.format(
                          material.quantityIssued ?? 0
                        );
                        const required = numberFormatter.format(
                          (material.quantity ?? 0) * totalPartsAfterCompletion
                        );
                        return (
                          <li
                            key={material.id}
                            className="flex items-center justify-between gap-4"
                          >
                            <span className="font-medium">
                              {material.itemReadableId}
                            </span>
                            <span className="tabular-nums">
                              <Trans>
                                {issued} of {required}
                              </Trans>
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                  </AlertDescription>
                </Alert>
              )}
              {hasUnissuedTrackedMaterials &&
                !blockedByUnissued &&
                type === "complete" && (
                  <Alert variant="destructive">
                    <LuTriangleAlert className="h-4 w-4" />
                    <AlertTitle>
                      <Trans>Unissued serial/batch materials</Trans>
                    </AlertTitle>
                    <AlertDescription>
                      <Trans>
                        There are serial or batch tracked materials on the bill
                        of material that have not been fully issued. Completing
                        without issuing may result in incorrect traceability
                        records.
                      </Trans>
                    </AlertDescription>
                    <label className="col-start-2 flex items-center gap-2 mt-2 cursor-pointer">
                      <Checkbox
                        isChecked={confirmedUnissued}
                        onCheckedChange={(checked) =>
                          setConfirmedUnissued(checked === true)
                        }
                        className="bg-primary"
                      />
                      <span className="text-sm">
                        <Trans>
                          I understand and want to complete without issuing
                        </Trans>
                      </span>
                    </label>
                  </Alert>
                )}

              {type === "finish" && !isOperationComplete && (
                <Alert variant="destructive">
                  <LuTriangleAlert className="h-4 w-4" />
                  <AlertTitle>
                    <Trans>Insufficient quantity</Trans>
                  </AlertTitle>
                  <AlertDescription>
                    <Trans>
                      The completed quantity for this operation is less than the
                      required quantity of {targetQuantity}.
                    </Trans>
                  </AlertDescription>
                </Alert>
              )}
              {type === "finish" && !allStepsRecorded && (
                <Alert variant="destructive">
                  <LuTriangleAlert className="h-4 w-4" />
                  <AlertTitle>
                    <Trans>Steps are missing</Trans>
                  </AlertTitle>
                  <AlertDescription>
                    <Trans>
                      Please record all steps for this operation before closing.
                    </Trans>
                  </AlertDescription>
                </Alert>
              )}
              {type !== "finish" && (
                <div className="flex items-end gap-2 w-full">
                  <div className="flex-grow">
                    <NumberControlled
                      name="quantity"
                      label={t`Quantity`}
                      value={quantity}
                      onChange={(value) => {
                        changeQuantity(value);
                        approval.reset();
                      }}
                      isReadOnly={parentIsSerial || logLocked}
                      minValue={0}
                      formatOptions={QUANTITY_FORMAT_OPTIONS}
                      size="lg"
                    />
                  </div>
                  {type === "complete" && !parentIsSerial && (
                    <Button
                      variant="secondary"
                      size="lg"
                      className="h-12"
                      disabled={logLocked}
                      onClick={() =>
                        changeQuantity(
                          targetQuantity - baseline.complete - baseline.reworked
                        )
                      }
                    >
                      <Trans>Complete All</Trans>
                    </Button>
                  )}
                </div>
              )}
              {canTag && (
                <div className="flex items-center justify-between rounded-lg border bg-card px-4 py-3">
                  <label
                    htmlFor={tagsSwitchId}
                    className="flex-1 cursor-pointer text-sm font-medium"
                  >
                    <Trans>Print partial ID tags</Trans>
                  </label>
                  <Switch
                    id={tagsSwitchId}
                    checked={tagsOn}
                    onCheckedChange={setTagsOn}
                    // Locked from submit, when the baseline is set: the router
                    // may never render its busy state.
                    disabled={logLocked || isSubmitting}
                  />
                </div>
              )}
              {canTag && tagsOn && logged === null && (
                <PartialIdTagFields
                  draft={draft}
                  total={quantity}
                  formatOptions={QUANTITY_FORMAT_OPTIONS}
                  isDisabled={logLocked}
                />
              )}
              {logged?.warning && (
                <Alert variant="warning">
                  <LuTriangleAlert className="h-4 w-4" />
                  <AlertTitle>
                    <Trans>The quantity is logged</Trans>
                  </AlertTitle>
                  <AlertDescription>{logged.warning}</AlertDescription>
                </Alert>
              )}
              {logged !== null && (
                <PartialIdTagsOutcome
                  save={tagSave.outcome}
                  printerName={tagSave.printerName}
                  onRetry={tagSave.save}
                />
              )}
              {type === "scrap" ? (
                <>
                  {parentIsSerial && (
                    <Alert>
                      <LuTriangleAlert className="h-4 w-4" />
                      <AlertTitle>
                        {trackedEntityReadableId ? (
                          <Trans>
                            Scrapping serial {trackedEntityReadableId}
                          </Trans>
                        ) : (
                          <Trans>Scrapping the selected serial</Trans>
                        )}
                      </AlertTitle>
                      <AlertDescription>
                        <Trans>
                          This unit will be permanently scrapped and a
                          replacement unit will be created.
                        </Trans>
                      </AlertDescription>
                    </Alert>
                  )}
                  <ScrapReason
                    name="scrapReasonId"
                    label={t`Scrap Reason`}
                    size="lg"
                  />
                  <TextArea label={t`Notes`} name="notes" size="lg" />
                  <ScrapApprovalStep
                    approval={approval}
                    isSubmitting={isSubmitting}
                  />
                </>
              ) : (
                <>
                  <NumberControlled
                    name="totalQuantity"
                    label={t`Total Quantity`}
                    formatOptions={QUANTITY_FORMAT_OPTIONS}
                    size="lg"
                    value={
                      quantity +
                      (type === "rework"
                        ? baseline.reworked
                        : baseline.complete)
                    }
                    isReadOnly
                  />
                </>
              )}
            </VStack>
          </ModalBody>
          <ModalFooter>
            <Button
              variant="secondary"
              size="lg"
              isDisabled={tagSave.isSaving || (tagsOn && isSubmitting)}
              onClick={closeDialog}
            >
              {logged ? <Trans>Close</Trans> : <Trans>Cancel</Trans>}
            </Button>

            {logged === null && (
              <Button
                size="lg"
                variant={
                  type === "scrap" ||
                  (!isOperationComplete && type === "finish")
                    ? "destructive"
                    : "primary"
                }
                type="submit"
                data-testid={getTestId("action", "submit")}
                isLoading={isSubmitting}
                disabled={
                  // Locked from submit, as the switch is: the router may render
                  // its busy state late, and a second tap would log twice.
                  logLocked ||
                  isSubmitting ||
                  (type === "scrap" && approval.isIncomplete) ||
                  (type === "complete" &&
                    hasUnissuedTrackedMaterials &&
                    (blockedByUnissued || !confirmedUnissued)) ||
                  // The lines must add up to the logged quantity.
                  (tagsOn && !linesMatch(quantity, draft.lines))
                }
              >
                {actionButtonMap[type]}
              </Button>
            )}
          </ModalFooter>
        </ValidatedForm>
      </ModalContent>
    </Modal>
  );
}
