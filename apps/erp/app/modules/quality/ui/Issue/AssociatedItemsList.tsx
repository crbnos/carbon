// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import { EPSILON } from "@carbon/database/precision";
import {
  Hidden,
  Input,
  Number as NumberInput,
  Select,
  Submit,
  ValidatedForm
} from "@carbon/form";
import { toastServiceError, useAction } from "@carbon/query";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Checkbox,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  HStack,
  IconButton,
  Modal,
  ModalBody,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  NumberField,
  NumberInput as NumberFieldInput,
  toast
} from "@carbon/react";
import { INPUT_FORMAT } from "@carbon/utils/format";
import { distinctItemText } from "@carbon/utils/items";
import { Trans, useLingui } from "@lingui/react/macro";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  LuArrowRightLeft,
  LuEllipsisVertical,
  LuSplit,
  LuTriangleAlert
} from "react-icons/lu";
import { useFetcher } from "react-router";
import { z } from "zod";
import { useDrawerItem, usePermissions } from "~/hooks";
import TrackedEntityStatus from "~/modules/inventory/ui/Traceability/TrackedEntityStatus";
import {
  assignIssueItemEntitiesValidator,
  disposition,
  splitIssueItemValidator
} from "~/modules/quality/quality.models";
import type { IssueAssociationNode } from "~/modules/quality/types";
import type { action as assignAction } from "~/routes/x+/issue+/item+/assign-entities";
import type { action as splitAction } from "~/routes/x+/issue+/item+/split";
import type { action } from "~/routes/x+/issue+/item+/update";
import { useItems } from "~/stores";
import { path } from "~/utils/path";
import { DispositionStatus } from "./DispositionStatus";

type AssociatedItemsListProps = {
  associatedItems: IssueAssociationNode["children"];
  isDisabled?: boolean;
  // True for an inspection-originated NCR: the reject already wrote off the
  // lot quantity, which closeIssue restores on Use As Is / Rework.
  isQuantityReadOnly?: boolean;
};

function DispositionQuantityInput({
  nonConformanceItemId,
  quantity
}: {
  nonConformanceItemId: string;
  quantity: number;
}) {
  const { t } = useLingui();
  const fetcher = useAction<typeof action>({
    onError: (data) => {
      toastServiceError(data);
    }
  });

  // Show the submitted value while the save is in flight; once the fetcher is
  // idle this falls back to the loader's quantity, which also resets the field
  // when the server rejects the change.
  const pending = fetcher.formData?.get("value");
  const value = typeof pending === "string" ? Number(pending) : quantity;
  // One save at a time: the next edit waits for the previous save and its
  // revalidation, so it carries the fresh quantity as expectedQuantity.
  const isSaving = fetcher.state !== "idle";

  return (
    <NumberField
      aria-label={t`Quantity`}
      value={value}
      minValue={0}
      formatOptions={INPUT_FORMAT.quantity}
      isReadOnly={isSaving}
      onChange={(next) => {
        if (
          isSaving ||
          !Number.isFinite(next) ||
          next < 0 ||
          Math.abs(next - quantity) <= EPSILON
        ) {
          return;
        }
        const formData = new FormData();
        formData.append("id", nonConformanceItemId);
        formData.append("field", "quantity");
        formData.append("value", String(next));
        formData.append("expectedQuantity", String(quantity));
        fetcher.submit(formData, {
          method: "post",
          action: path.to.updateIssueItem
        });
      }}
    >
      <NumberFieldInput size="sm" className="pr-2 tabular-nums" />
    </NumberField>
  );
}

type EntityLink = {
  id: string;
  quantity: number;
  trackedEntityId: string;
  trackedEntity: {
    id: string;
    readableId: string | null;
    status: string;
    quantity: number;
    attributes: Record<string, string> | null;
  } | null;
};

function EntityLabel({ link }: { link: EntityLink }) {
  const readableId = link.trackedEntity?.readableId;
  const idSlice = link.trackedEntityId.slice(0, 8);
  if (readableId) {
    return (
      <span className="font-mono truncate">
        {readableId}
        <span className="text-muted-foreground"> / {idSlice}</span>
      </span>
    );
  }
  return <span className="font-mono truncate">{idSlice}</span>;
}

type SplitTarget = {
  id: string;
  itemId: string;
  maxQuantity: number;
  itemReadableId: string;
  links: EntityLink[];
};

type MoveTarget = {
  sourceRowId: string;
  links: EntityLink[];
  siblings: { id: string; disposition: string; itemReadableId: string }[];
};

export function AssociatedItemsList({
  associatedItems,
  isDisabled = false,
  isQuantityReadOnly = false
}: AssociatedItemsListProps) {
  const [items] = useItems();
  const { t } = useLingui();
  const permissions = usePermissions();
  const fetcher = useAction<typeof action>({
    onError: (data) => {
      toastServiceError(data);
    }
  });
  const splitFetcher = useFetcher<typeof splitAction>();
  const assignFetcher = useFetcher<typeof assignAction>();
  const splitModal = useDrawerItem<SplitTarget>();
  const moveModal = useDrawerItem<MoveTarget>();
  const { item: splitTarget, close: closeSplitModal } = splitModal;
  const { item: moveTarget, close: closeMoveModal } = moveModal;
  const [dragOverRowId, setDragOverRowId] = useState<string | null>(null);

  useEffect(() => {
    if (
      splitFetcher.data &&
      "error" in splitFetcher.data &&
      splitFetcher.data?.error
    ) {
      toast.error(splitFetcher.data.error.message);
    }
    if (splitFetcher.state === "idle" && (splitFetcher.data as any)?.success) {
      closeSplitModal();
    }
  }, [closeSplitModal, splitFetcher.data, splitFetcher.state]);

  useEffect(() => {
    if (
      assignFetcher.data &&
      "error" in assignFetcher.data &&
      assignFetcher.data?.error
    ) {
      toast.error(assignFetcher.data.error.message);
    }
    if (
      assignFetcher.state === "idle" &&
      (assignFetcher.data as any)?.success
    ) {
      closeMoveModal();
    }
  }, [assignFetcher.data, assignFetcher.state, closeMoveModal]);

  const onUpdateDisposition = useCallback(
    (nonConformanceItemId: string, dispositionValue: string | null) => {
      const formData = new FormData();
      formData.append("id", nonConformanceItemId);
      formData.append("field", "disposition");
      formData.append("value", dispositionValue ?? "");

      fetcher.submit(formData, {
        method: "post",
        action: path.to.updateIssueItem
      });
    },
    [fetcher]
  );

  const onMoveEntity = useCallback(
    (
      sourceRowId: string,
      targetRowId: string,
      assignment: { trackedEntityId: string; quantity: number }
    ) => {
      const formData = new FormData();
      formData.append("nonConformanceItemId", sourceRowId);
      formData.append("targetItemId", targetRowId);
      formData.append("entityAssignments", JSON.stringify([assignment]));

      assignFetcher.submit(formData, {
        method: "post",
        action: path.to.assignIssueItemEntities
      });
    },
    [assignFetcher]
  );

  const rows = useMemo(() => {
    if (!associatedItems) return [];
    return associatedItems.map((child) => {
      const row = child as any;
      const links: EntityLink[] = Array.isArray(row.links) ? row.links : [];
      const quantity = Number(row.quantity ?? 0);
      const linkedSum = links.reduce(
        (acc, l) => acc + Number(l.quantity ?? 0),
        0
      );
      return {
        child,
        row,
        links,
        quantity,
        linkedSum,
        disposition: row.disposition as string | null | undefined,
        pending:
          !row.disposition || row.disposition === "Pending" ? true : false,
        // Only tracked rows reconcile a per-entity quantity sum; a non-tracked
        // row carries its quantity directly with no links to add up.
        sumMismatch:
          links.length > 0 && Math.abs(linkedSum - quantity) > EPSILON
      };
    });
  }, [associatedItems]);

  if (!associatedItems || associatedItems.length === 0) {
    return null;
  }

  // Every associated item row is dispositionable — tracked rows route physical
  // entities (chips, split, move), non-tracked rows (Inventory / Non-Inventory,
  // e.g. an NCR from a job-operation part) carry a plain quantity and just get
  // the disposition Select. The closure validator applies the same rule.
  const dispositionableRows = rows;
  if (dispositionableRows.length === 0) {
    return null;
  }

  const canEdit =
    permissions.has(Permissions.Quality.Issues.Edit) && !isDisabled;
  // Tracked rows (with entity links) derive their quantity from the links, so
  // only link-less rows get the input; the update route enforces the same.
  const canEditQuantity = canEdit && !isQuantityReadOnly;
  const blockingRows = dispositionableRows.filter(
    (r) => r.pending || r.sumMismatch
  );

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          {dispositionableRows.length > 1 ? t`Dispositions` : t`Disposition`}
        </CardTitle>
      </CardHeader>
      <CardContent>
        {blockingRows.length > 0 && (
          <Alert variant="warning" className="mb-4">
            <LuTriangleAlert className="size-4" />
            <AlertTitle>
              <Trans>Closure blocked</Trans>
            </AlertTitle>
            <AlertDescription>
              <Trans>
                Resolve these before completing the NCR: every row must have a
                non-Pending disposition, and its linked entity quantities must
                match the row quantity.
              </Trans>
            </AlertDescription>
          </Alert>
        )}
        <ul className="flex flex-col divide-y divide-border">
          {dispositionableRows.map((r) => {
            const item = items.find((i) => i.id === r.child.documentId);
            if (!item) return null;

            const sameItemSiblings = dispositionableRows.filter(
              (s) =>
                s.child.id !== r.child.id &&
                s.child.documentId === r.child.documentId
            );
            const siblings = dispositionableRows
              .filter((s) => s.child.id !== r.child.id)
              .map((s) => ({
                id: s.child.id as string,
                disposition: (s.disposition ?? "Pending") as string,
                itemReadableId: item.readableIdWithRevision
              }));
            // Split breaks a portion of the row onto a new disposition row so
            // MRB can decide each portion (e.g. scrap N, use-as-is the rest).
            // A single batch lot is subdivided server-side (a new tracked
            // entity is created for the split-off quantity); a non-tracked row
            // is a pure quantity split. Any row with quantity > 1 is splittable.
            const canSplit = r.quantity > 1;
            // Moving entities only applies to tracked rows that own links.
            const canMove = r.links.length > 0 && siblings.length > 0;
            const hasRowActions = canSplit || canMove;
            const isDropTarget =
              canEdit &&
              sameItemSiblings.length > 0 &&
              dragOverRowId === r.child.id;

            return (
              <li
                key={r.child.id}
                className={`py-4 first:pt-0 last:pb-0 transition-colors rounded-md ${
                  isDropTarget ? "bg-accent/40 ring-2 ring-accent" : ""
                }`}
                data-blocked={r.pending || r.sumMismatch ? "true" : undefined}
                onDragOver={(e) => {
                  if (!canEdit) return;
                  const marker =
                    `application/x-issue-item:${item.id}`.toLowerCase();
                  const matches = Array.from(e.dataTransfer.types).some(
                    (t) => t.toLowerCase() === marker
                  );
                  if (!matches) return;
                  e.preventDefault();
                  e.dataTransfer.dropEffect = "move";
                  setDragOverRowId(r.child.id);
                }}
                onDragLeave={(e) => {
                  if (e.currentTarget.contains(e.relatedTarget as Node)) return;
                  setDragOverRowId((id) => (id === r.child.id ? null : id));
                }}
                onDrop={(e) => {
                  if (!canEdit) return;
                  setDragOverRowId(null);
                  const payload = e.dataTransfer.getData("application/json");
                  if (!payload) return;
                  try {
                    const data = JSON.parse(payload) as {
                      sourceRowId: string;
                      itemId: string;
                      trackedEntityId: string;
                      quantity: number;
                    };
                    if (data.itemId !== item.id) return;
                    if (data.sourceRowId === r.child.id) return;
                    e.preventDefault();
                    onMoveEntity(data.sourceRowId, r.child.id, {
                      trackedEntityId: data.trackedEntityId,
                      quantity: data.quantity
                    });
                  } catch {
                    // ignore malformed drag payload
                  }
                }}
              >
                <div className="flex items-start w-full gap-4 max-md:flex-wrap max-md:gap-y-2">
                  <div className="flex flex-col min-w-0 flex-1 max-md:basis-full">
                    <h3 className="font-semibold truncate">
                      {item.readableIdWithRevision}
                    </h3>
                    {distinctItemText(
                      item.readableIdWithRevision,
                      item.name
                    ) && (
                      <p className="text-xs text-muted-foreground truncate">
                        {item.name}
                      </p>
                    )}
                  </div>
                  <div className="w-20 shrink-0 flex flex-col gap-1">
                    <span className="text-xs font-medium text-muted-foreground">
                      <Trans>Quantity</Trans>
                    </span>
                    {canEditQuantity && r.links.length === 0 ? (
                      <DispositionQuantityInput
                        nonConformanceItemId={r.child.id as string}
                        quantity={r.quantity}
                      />
                    ) : (
                      <span className="h-8 flex items-center text-sm tabular-nums">
                        {r.quantity}
                      </span>
                    )}
                  </div>
                  <ValidatedForm
                    defaultValues={{
                      disposition: r.disposition ?? "Pending"
                    }}
                    validator={z.object({
                      disposition: z.string()
                    })}
                    className="w-[150px] shrink-0 items-center"
                  >
                    <Select
                      options={disposition.map((d) => ({
                        value: d,
                        label: <DispositionStatus disposition={d} />
                      }))}
                      isReadOnly={!canEdit}
                      label={t`Status`}
                      name="disposition"
                      inline={(value) => {
                        return (
                          <div className="h-8 flex items-center min-w-0 max-w-full">
                            <DispositionStatus disposition={value} />
                          </div>
                        );
                      }}
                      onChange={(value) => {
                        if (value) {
                          onUpdateDisposition(r.child.id, value.value);
                        }
                      }}
                    />
                  </ValidatedForm>
                  <div className="w-10 shrink-0 flex items-start justify-end">
                    {canEdit && hasRowActions && (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <IconButton
                            size="md"
                            variant="secondary"
                            aria-label={t`More actions`}
                            icon={<LuEllipsisVertical />}
                          />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          {canSplit && (
                            <DropdownMenuItem
                              onClick={() =>
                                splitModal.open({
                                  id: r.child.id as string,
                                  itemId: item.id,
                                  maxQuantity: r.quantity,
                                  itemReadableId: item.readableIdWithRevision,
                                  links: r.links
                                })
                              }
                            >
                              <LuSplit className="mr-2 size-4" />
                              <Trans>Split line</Trans>
                            </DropdownMenuItem>
                          )}
                          {canMove && (
                            <DropdownMenuItem
                              onClick={() =>
                                moveModal.open({
                                  sourceRowId: r.child.id as string,
                                  links: r.links,
                                  siblings
                                })
                              }
                            >
                              <LuArrowRightLeft className="mr-2 size-4" />
                              <Trans>Move entities…</Trans>
                            </DropdownMenuItem>
                          )}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    )}
                  </div>
                </div>

                {r.links.length > 0 && (
                  <ul className="mt-3 flex flex-wrap gap-1.5 pl-0.5">
                    {r.links.map((link) => {
                      const draggable = canEdit && sameItemSiblings.length > 0;
                      return (
                        <li
                          key={link.id}
                          draggable={draggable}
                          onDragStart={(e) => {
                            if (!draggable) return;
                            e.dataTransfer.effectAllowed = "move";
                            e.dataTransfer.setData(
                              "application/json",
                              JSON.stringify({
                                sourceRowId: r.child.id,
                                itemId: item.id,
                                trackedEntityId: link.trackedEntityId,
                                quantity: Number(link.quantity)
                              })
                            );
                            e.dataTransfer.setData(
                              `application/x-issue-item:${item.id}`,
                              "1"
                            );
                          }}
                          className={`inline-flex items-center gap-2 rounded-full border border-border bg-muted/40 py-1 pl-2.5 pr-1.5 text-xs ${
                            draggable
                              ? "cursor-grab active:cursor-grabbing hover:bg-muted/70"
                              : ""
                          }`}
                        >
                          <EntityLabel link={link} />
                          <TrackedEntityStatus
                            status={link.trackedEntity?.status as any}
                          />
                        </li>
                      );
                    })}
                  </ul>
                )}

                {r.sumMismatch && (
                  <p className="mt-2 text-xs text-warning-foreground">
                    <Trans>
                      Linked entity quantity ({r.linkedSum}) does not match row
                      quantity ({r.quantity}).
                    </Trans>
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      </CardContent>

      {splitTarget && (
        <SplitLineModal
          open={splitModal.isOpen}
          target={splitTarget}
          fetcher={splitFetcher}
          onClose={closeSplitModal}
        />
      )}

      {moveTarget && (
        <MoveEntitiesModal
          open={moveModal.isOpen}
          target={moveTarget}
          fetcher={assignFetcher}
          onClose={closeMoveModal}
        />
      )}
    </Card>
  );
}

type SplitLineModalProps = {
  target: SplitTarget;
  fetcher: ReturnType<typeof useFetcher<typeof splitAction>>;
  open: boolean;
  onClose: () => void;
};

function SplitLineModal({ open, onClose, ...props }: SplitLineModalProps) {
  return (
    <Modal
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <ModalContent>
        <SplitLineBody onClose={onClose} {...props} />
      </ModalContent>
    </Modal>
  );
}

function SplitLineBody({
  target,
  fetcher,
  onClose
}: Omit<SplitLineModalProps, "open">) {
  const { t } = useLingui();
  const isSubmitting = fetcher.state !== "idle";
  const hasMultipleEntities = target.links.length > 1;

  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [splitQty, setSplitQty] = useState(1);

  const selectedAssignments = target.links
    .filter((l) => selected[l.trackedEntityId])
    .map((l) => ({
      trackedEntityId: l.trackedEntityId,
      quantity: Number(l.quantity)
    }));

  const selectedSum = selectedAssignments.reduce(
    (acc, a) => acc + a.quantity,
    0
  );
  // The split-off portion must leave something on the original row, so it has
  // to be a whole positive quantity strictly less than the current quantity.
  const splitQtyValid =
    Number.isFinite(splitQty) && splitQty >= 1 && splitQty < target.maxQuantity;
  const canSubmit = hasMultipleEntities
    ? selectedAssignments.length > 0 &&
      selectedSum > 0 &&
      selectedSum < target.maxQuantity
    : splitQtyValid;

  return (
    <>
      <ModalHeader>
        <ModalTitle>
          <Trans>Split line</Trans>
        </ModalTitle>
        <ModalDescription>
          <Trans>
            Move some of the quantity into a new disposition row so MRB can
            decide each portion separately (e.g. scrap some, rework some).
          </Trans>
        </ModalDescription>
      </ModalHeader>
      <ValidatedForm
        fetcher={fetcher}
        method="post"
        action={path.to.splitIssueItem}
        validator={splitIssueItemValidator}
        defaultValues={{
          id: target.id,
          itemId: target.itemId,
          splitQuantity: hasMultipleEntities ? undefined : 1
        }}
      >
        <ModalBody>
          <Hidden name="id" />
          <Hidden name="itemId" />
          <input
            type="hidden"
            name="entityAssignments"
            value={
              hasMultipleEntities ? JSON.stringify(selectedAssignments) : ""
            }
          />
          <div className="flex flex-col gap-4 w-full">
            <Input
              name="currentQuantity"
              label={t`Current quantity`}
              isReadOnly
              value={String(target.maxQuantity)}
            />
            {hasMultipleEntities ? (
              <div className="flex flex-col gap-2">
                <label className="text-sm font-medium">
                  <Trans>Entities to split off</Trans>
                </label>
                <ul className="flex flex-col divide-y divide-border border border-border rounded-md max-h-64 overflow-y-auto">
                  {target.links.map((link) => (
                    <li
                      key={link.id}
                      className="flex items-center gap-2 text-sm px-3 py-2"
                    >
                      <Checkbox
                        aria-labelledby={`split-entity-${link.id}`}
                        checked={!!selected[link.trackedEntityId]}
                        onCheckedChange={(checked) =>
                          setSelected((prev) => ({
                            ...prev,
                            [link.trackedEntityId]: checked === true
                          }))
                        }
                      />
                      <div
                        id={`split-entity-${link.id}`}
                        className="text-xs flex-1 min-w-0"
                      >
                        <EntityLabel link={link} />
                      </div>
                      <TrackedEntityStatus
                        status={link.trackedEntity?.status as any}
                      />
                    </li>
                  ))}
                </ul>
                <p className="text-xs text-muted-foreground">
                  <Trans>
                    Selected: {selectedSum} / remaining after split:{" "}
                    {target.maxQuantity - selectedSum}
                  </Trans>
                </p>
              </div>
            ) : (
              <NumberInput
                name="splitQuantity"
                label={t`Split off quantity`}
                minValue={1}
                maxValue={target.maxQuantity - 1}
                onChange={setSplitQty}
                helperText={t`Remaining after split stays on the original row.`}
              />
            )}
            {!hasMultipleEntities && !splitQtyValid && (
              <p className="text-xs text-destructive-foreground">
                <Trans>
                  Enter a quantity between 1 and {target.maxQuantity - 1}.
                </Trans>
              </p>
            )}
          </div>
        </ModalBody>
        <ModalFooter>
          <HStack spacing={2}>
            <Button variant="secondary" onClick={onClose}>
              <Trans>Cancel</Trans>
            </Button>
            <Submit
              isDisabled={isSubmitting || !canSubmit}
              isLoading={isSubmitting}
            >
              <Trans>Split</Trans>
            </Submit>
          </HStack>
        </ModalFooter>
      </ValidatedForm>
    </>
  );
}

type MoveEntitiesModalProps = {
  target: MoveTarget;
  fetcher: ReturnType<typeof useFetcher<typeof assignAction>>;
  open: boolean;
  onClose: () => void;
};

function MoveEntitiesModal({
  open,
  onClose,
  ...props
}: MoveEntitiesModalProps) {
  return (
    <Modal
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <ModalContent>
        <MoveEntitiesBody onClose={onClose} {...props} />
      </ModalContent>
    </Modal>
  );
}

function MoveEntitiesBody({
  target,
  fetcher,
  onClose
}: Omit<MoveEntitiesModalProps, "open">) {
  const isSubmitting = fetcher.state !== "idle";
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [targetItemId, setTargetItemId] = useState<string>(
    target.siblings[0]?.id ?? ""
  );

  const selectedAssignments = target.links
    .filter((l) => selected[l.trackedEntityId])
    .map((l) => ({
      trackedEntityId: l.trackedEntityId,
      quantity: Number(l.quantity)
    }));

  const canSubmit = selectedAssignments.length > 0 && targetItemId !== "";

  return (
    <>
      <ModalHeader>
        <ModalTitle>
          <Trans>Move entities</Trans>
        </ModalTitle>
        <ModalDescription>
          <Trans>
            Reassign specific tracked entities from this row to another
            disposition row.
          </Trans>
        </ModalDescription>
      </ModalHeader>
      <ValidatedForm
        fetcher={fetcher}
        method="post"
        action={path.to.assignIssueItemEntities}
        validator={assignIssueItemEntitiesValidator}
        defaultValues={{
          nonConformanceItemId: target.sourceRowId,
          targetItemId
        }}
      >
        <ModalBody>
          <div className="flex flex-col gap-4 w-full">
            <Hidden name="nonConformanceItemId" />
            <input type="hidden" name="targetItemId" value={targetItemId} />
            <input
              type="hidden"
              name="entityAssignments"
              value={JSON.stringify(selectedAssignments)}
            />
            <div className="flex flex-col gap-2">
              <label
                htmlFor="move-target-disposition-row"
                className="text-sm font-medium"
              >
                <Trans>Target disposition row</Trans>
              </label>
              <select
                id="move-target-disposition-row"
                className="border border-border rounded-md px-3 py-2 text-sm bg-background"
                value={targetItemId}
                onChange={(e) => setTargetItemId(e.target.value)}
              >
                {target.siblings.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.disposition}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-col gap-2">
              <label className="text-sm font-medium">
                <Trans>Entities to move</Trans>
              </label>
              <ul className="flex flex-col divide-y divide-border border border-border rounded-md max-h-64 overflow-y-auto">
                {target.links.map((link) => (
                  <li
                    key={link.id}
                    className="flex items-center gap-2 text-sm px-3 py-2"
                  >
                    <Checkbox
                      aria-labelledby={`move-entity-${link.id}`}
                      checked={!!selected[link.trackedEntityId]}
                      onCheckedChange={(checked) =>
                        setSelected((prev) => ({
                          ...prev,
                          [link.trackedEntityId]: checked === true
                        }))
                      }
                    />
                    <div
                      id={`move-entity-${link.id}`}
                      className="text-xs flex-1 min-w-0"
                    >
                      <EntityLabel link={link} />
                    </div>
                    <TrackedEntityStatus
                      status={link.trackedEntity?.status as any}
                    />
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </ModalBody>
        <ModalFooter>
          <HStack spacing={2}>
            <Button variant="secondary" onClick={onClose}>
              <Trans>Cancel</Trans>
            </Button>
            <Submit
              isDisabled={isSubmitting || !canSubmit}
              isLoading={isSubmitting}
            >
              <Trans>Move</Trans>
            </Submit>
          </HStack>
        </ModalFooter>
      </ValidatedForm>
    </>
  );
}
