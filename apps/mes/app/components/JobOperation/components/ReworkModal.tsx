// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Result } from "@carbon/auth";
import type { Database } from "@carbon/database";
import {
  Hidden,
  NumberControlled,
  Select,
  TextArea,
  ValidatedForm
} from "@carbon/form";
import { useAction } from "@carbon/query";
import {
  Button,
  Checkbox,
  HStack,
  Input,
  Modal,
  ModalBody,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  VStack
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { type RefObject, useEffect, useMemo, useState } from "react";
import { useFetcher } from "react-router";
import {
  CORRECTION_TARGET_PREFIX,
  triggerReworkValidator
} from "#/services/models";
import type { OperationWithDetails } from "#/services/types";
import { path } from "#/utils/path";
import { isUnitOnHold, type UnitHolds } from "#/utils/unitHold";
import { bySerialNumber } from "#/utils/units";

type UpstreamOperation = {
  id: string;
  processId: string;
  description: string | null;
  order: number;
  status: string;
  jobMakeMethod: {
    item: { name: string | null } | null;
  } | null;
};

type TrackedEntity = Database["public"]["Tables"]["trackedEntity"]["Row"] & {
  inOperationScope?: boolean;
};

type ReworkTargets = {
  operations: UpstreamOperation[];
  corrections?: { id: string; name: string; returnTo: string }[];
};

/**
 * The earlier operations and the part's corrections an operation can send
 * units to. Loaded once per mount: the parent remounts the modal on each open.
 */
function useReworkTargets(operationId: string) {
  const { data, load } = useFetcher<ReworkTargets>();
  useEffect(() => {
    load(path.to.reworkTargets(operationId));
  }, [load, operationId]);
  return data;
}

export function ReworkModal({
  operation,
  jobId,
  isOpen,
  onClose,
  trackedEntities: allEntities = [],
  unitHolds,
  parentIsSerial,
  parentIsBatch,
  returnFocusRef
}: {
  operation: OperationWithDetails;
  jobId: string;
  isOpen: boolean;
  onClose: () => void;
  trackedEntities?: TrackedEntity[];
  unitHolds: UnitHolds | undefined;
  parentIsSerial?: boolean;
  parentIsBatch?: boolean;
  // Where focus goes on close when the control that opened the modal is gone
  // (an item in a sheet that closed as the modal opened).
  returnFocusRef?: RefObject<HTMLElement | null>;
}) {
  const { t } = useLingui();
  // The modal opens from state, not a DialogTrigger, so Radix has no trigger
  // to return focus to and it falls to <body>. Remember the opener instead.
  const [opener] = useState(() =>
    typeof document === "undefined"
      ? null
      : (document.activeElement as HTMLElement | null)
  );
  // The route's flash already toasts the result.
  const fetcher = useAction<Result>({
    onSuccess: (data) => {
      if (data?.success) onClose();
    }
  });
  const reworkTargets = useReworkTargets(operation.id);

  const trackedEntities = useMemo(
    () =>
      allEntities.filter(
        (entity) =>
          entity.inOperationScope !== false &&
          (!parentIsSerial || !isUnitOnHold(unitHolds, entity.id))
      ),
    [allEntities, parentIsSerial, unitHolds]
  );

  const maxQuantity = operation.operationQuantity ?? 0;
  const defaultQuantity = Math.max(
    maxQuantity -
      (operation.quantityComplete ?? 0) -
      (operation.quantityScrapped ?? 0),
    1
  );
  // The parent remounts this modal on every open (`key`), so these start
  // fresh each time; a lone unit or batch is chosen for the operator.
  const [quantity, setQuantity] = useState(defaultQuantity);
  const [selectedEntityIds, setSelectedEntityIds] = useState<Set<string>>(() =>
    parentIsSerial && trackedEntities.length === 1
      ? new Set([trackedEntities[0].id])
      : new Set()
  );
  const [scanInput, setScanInput] = useState("");
  const [selectedBatchId, setSelectedBatchId] = useState(() =>
    parentIsBatch && trackedEntities.length === 1 ? trackedEntities[0].id : ""
  );

  const targets = reworkTargets?.operations ?? [];
  const corrections = reworkTargets?.corrections ?? [];

  const filteredEntities = useMemo(() => {
    const listed = bySerialNumber(trackedEntities);
    if (!scanInput) return listed;
    const search = scanInput.toLowerCase();
    return listed.filter(
      (e) =>
        e.id.toLowerCase().includes(search) ||
        e.readableId?.toLowerCase().includes(search)
    );
  }, [trackedEntities, scanInput]);

  const toggleEntity = (id: string) => {
    setSelectedEntityIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleScanKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      const match = trackedEntities.find(
        (entity) => entity.id === scanInput || entity.readableId === scanInput
      );
      if (match) {
        setSelectedEntityIds((prev) => new Set(prev).add(match.id));
        setScanInput("");
      }
    }
  };

  const selectedSerialIds = trackedEntities
    .filter((entity) => selectedEntityIds.has(entity.id))
    .map((entity) => entity.id);
  const serialQuantity = selectedSerialIds.length;
  const selectedBatch = trackedEntities.find((e) => e.id === selectedBatchId);
  const batchMaxQuantity = selectedBatch
    ? Number(selectedBatch.quantity)
    : maxQuantity;

  const trackedEntityIdsValue = parentIsSerial
    ? JSON.stringify(selectedSerialIds)
    : parentIsBatch && selectedBatchId
      ? JSON.stringify([selectedBatchId])
      : undefined;

  return (
    <Modal
      open={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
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
          method="post"
          action={path.to.triggerRework}
          validator={triggerReworkValidator}
          defaultValues={{
            jobId,
            triggeredAtJobOperationId: operation.id,
            targetJobOperationId: "",
            reason: "",
            quantity: defaultQuantity
          }}
          fetcher={fetcher}
        >
          <ModalHeader>
            <ModalTitle>
              <Trans>Create Rework</Trans>
            </ModalTitle>
            <ModalDescription>
              {corrections.length > 0 ? (
                <Trans>
                  Go back to an earlier operation to redo every operation from
                  there, or send the unit through a correction, such as a rework
                  station.
                </Trans>
              ) : (
                <Trans>
                  Select the operation to go back to. All operations from that
                  point to the current operation will be redone.
                </Trans>
              )}
            </ModalDescription>
          </ModalHeader>
          <ModalBody>
            <Hidden name="jobId" value={jobId} />
            <Hidden name="triggeredAtJobOperationId" value={operation.id} />
            {trackedEntityIdsValue && (
              <Hidden name="trackedEntityIds" value={trackedEntityIdsValue} />
            )}
            <VStack spacing={2}>
              <Select
                name="targetJobOperationId"
                label={
                  corrections.length > 0
                    ? t`Go back to operation, or run a correction`
                    : t`Go back to operation`
                }
                size="lg"
                autoSelectSingleOption
                options={[
                  ...targets.map((op) => ({
                    value: op.id,
                    label: op.jobMakeMethod?.item?.name ? (
                      <span>
                        {op.description || op.processId}
                        <span className="text-muted-foreground text-xs ml-2">
                          {op.jobMakeMethod.item.name}
                        </span>
                      </span>
                    ) : (
                      op.description || op.processId
                    )
                  })),
                  // A correction runs its own operations for these units
                  // only, then re-inspects or continues as it is set up.
                  ...corrections.map((correction) => ({
                    value: `${CORRECTION_TARGET_PREFIX}${correction.id}`,
                    label: t`Correction: ${correction.name}`
                  }))
                ]}
              />

              {parentIsSerial ? (
                <div>
                  <Hidden name="quantity" value={String(serialQuantity || 1)} />
                  <div className="w-full flex flex-col gap-2">
                    <label className="text-xs font-medium text-muted-foreground">
                      <Trans>Serial numbers</Trans>
                      {serialQuantity > 0 && (
                        <span className="ml-1.5">
                          ({serialQuantity} selected)
                        </span>
                      )}
                    </label>
                    <Input
                      value={scanInput}
                      onChange={(e) => setScanInput(e.target.value)}
                      onKeyDown={handleScanKeyDown}
                      placeholder={t`Scan or search serial number...`}
                      aria-label={t`Serial numbers`}
                      size="lg"
                    />
                    <div className="max-h-48 overflow-y-auto rounded-lg border">
                      {filteredEntities.length === 0 ? (
                        <div className="py-6 text-center text-sm text-muted-foreground">
                          <Trans>No serial numbers found</Trans>
                        </div>
                      ) : (
                        filteredEntities.map((entity) => (
                          <label
                            key={entity.id}
                            className="flex items-center gap-3 px-3 py-2.5 cursor-pointer transition-colors hover:bg-muted/50 border-b last:border-b-0"
                          >
                            <Checkbox
                              isChecked={selectedEntityIds.has(entity.id)}
                              onCheckedChange={() => toggleEntity(entity.id)}
                              aria-label={entity.readableId || entity.id}
                            />
                            <div className="flex flex-col min-w-0">
                              {entity.readableId ? (
                                <>
                                  <span className="text-sm font-medium truncate">
                                    {entity.readableId}
                                  </span>
                                  <span className="text-xs text-muted-foreground font-mono truncate">
                                    {entity.id}
                                  </span>
                                </>
                              ) : (
                                <span className="text-xs text-muted-foreground font-mono truncate">
                                  {entity.id}
                                </span>
                              )}
                            </div>
                          </label>
                        ))
                      )}
                    </div>
                  </div>
                </div>
              ) : parentIsBatch ? (
                <>
                  <Select
                    name="_batchSelect"
                    label={t`Batch`}
                    size="lg"
                    autoSelectSingleOption
                    options={trackedEntities.map((entity) => ({
                      value: entity.id,
                      label: `${entity.readableId || entity.id} (qty: ${entity.quantity})`
                    }))}
                    onChange={(option) => {
                      const lot = trackedEntities.find(
                        (e) => e.id === option?.value
                      );
                      setSelectedBatchId(lot?.id ?? "");
                      if (lot) {
                        setQuantity((q) => Math.min(q, Number(lot.quantity)));
                      }
                    }}
                  />
                  <NumberControlled
                    name="quantity"
                    label={t`Quantity`}
                    value={quantity}
                    onChange={setQuantity}
                    minValue={1}
                    maxValue={batchMaxQuantity}
                    size="lg"
                  />
                </>
              ) : (
                <NumberControlled
                  name="quantity"
                  label={t`Quantity`}
                  value={quantity}
                  onChange={setQuantity}
                  minValue={1}
                  maxValue={maxQuantity}
                  size="lg"
                />
              )}

              <TextArea
                name="reason"
                label={t`Reason for rework`}
                placeholder={t`Describe what needs to be reworked...`}
                size="lg"
              />
            </VStack>
          </ModalBody>
          <ModalFooter>
            <HStack>
              <Button variant="secondary" size="lg" onClick={onClose}>
                <Trans>Cancel</Trans>
              </Button>
              <Button
                type="submit"
                size="lg"
                isDisabled={
                  fetcher.state !== "idle" ||
                  (parentIsSerial && serialQuantity === 0)
                }
                isLoading={fetcher.state !== "idle"}
              >
                <Trans>Create Rework</Trans>
              </Button>
            </HStack>
          </ModalFooter>
        </ValidatedForm>
      </ModalContent>
    </Modal>
  );
}
