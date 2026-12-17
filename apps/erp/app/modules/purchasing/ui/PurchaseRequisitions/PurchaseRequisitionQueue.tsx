// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useAction } from "@carbon/query";
import {
  Button,
  Checkbox,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuIcon,
  DropdownMenuItem,
  DropdownMenuTrigger,
  HStack,
  IconButton,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  Table,
  Tbody,
  Td,
  Textarea,
  Th,
  Thead,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  toast,
  Tr
} from "@carbon/react";
import { formatDate } from "@carbon/utils/date";
import { plural } from "@lingui/core/macro";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { useMemo, useState } from "react";
import { LuBan, LuEllipsis, LuMessageSquareText } from "react-icons/lu";
import { Link, useNavigate } from "react-router";
import { EmployeeAvatar } from "~/components";
import { useCompanyToday, useQuantityFormatter } from "~/hooks";
import type { PurchaseRequisitionQueueRow } from "~/modules/purchasing/purchasing.service";
import { path } from "~/utils/path";
import PurchaseRequisitionSupplierPicker from "./PurchaseRequisitionSupplierPicker";

type QueueAction =
  | { action: "order"; ids: string[] }
  | { action: "setSupplier"; ids: string[]; supplierId: string }
  | { action: "dismiss"; ids: string[]; reason: string };

type OrderResult = {
  ordered: { requisitionId: string; purchaseOrderId: string }[];
  purchaseOrders: { id: string; purchaseOrderId: string }[];
  refused: { id: string; message: string }[];
  alreadyHandled: string[];
};

export default function PurchaseRequisitionQueue({
  rows,
  showLocation
}: {
  rows: PurchaseRequisitionQueueRow[];
  /** Off when the queue is filtered to one location: every row would repeat it under its date. */
  showLocation: boolean;
}) {
  const { t } = useLingui();
  const navigate = useNavigate();
  const today = useCompanyToday();
  const formatQuantity = useQuantityFormatter();
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [dismissing, setDismissing] = useState<string[] | null>(null);
  const [reason, setReason] = useState("");

  // Requisitions ordered or dismissed leave the list on revalidation; drop them
  // from the selection as they go.
  const visibleSelected = useMemo(
    () => rows.filter((row) => selected.has(row.id)).map((row) => row.id),
    [rows, selected]
  );

  const order = useAction<OrderResult>({
    onSuccess: (data) => {
      if (!("ordered" in data)) return;
      const pos = data.purchaseOrders;
      if (data.ordered.length > 0) {
        const count = data.ordered.length;
        const names = pos.map((po) => po.purchaseOrderId).join(", ");
        const only = pos.length === 1 ? pos[0] : null;
        const poNumber = only?.purchaseOrderId;
        toast.success(
          t`Ordered ${plural(count, { one: "# requisition", other: "# requisitions" })} on ${names}`,
          {
            // long enough to reach for the button
            duration: 10_000,
            action: only
              ? {
                  label: t`Open ${poNumber}`,
                  onClick: () => navigate(path.to.purchaseOrder(only.id))
                }
              : {
                  label: t`Open orders`,
                  onClick: () => navigate(path.to.purchaseOrders)
                }
          }
        );
      }
      for (const refusal of data.refused) toast.error(refusal.message);
      const handled = data.alreadyHandled.length;
      if (handled > 0) {
        toast.info(
          t`${plural(handled, { one: "# requisition was already handled", other: "# requisitions were already handled" })}`
        );
      }
      setSelected(new Set());
    }
  });
  const change = useAction();

  const submit = (
    fetcher: typeof order | typeof change,
    payload: QueueAction
  ) =>
    fetcher.submit(payload, {
      method: "post",
      action: path.to.purchaseRequisitions,
      encType: "application/json"
    });

  const toggle = (id: string, on: boolean) =>
    setSelected((current) => {
      const next = new Set(current);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  const rowMenuLabel = (part: string) => t`More options for ${part}`;

  const allSelected = rows.length > 0 && visibleSelected.length === rows.length;

  return (
    <div className="flex flex-col gap-2 w-full">
      <HStack className="w-full justify-between px-4 py-2 border-b border-border">
        <span className="text-sm text-muted-foreground">
          {visibleSelected.length > 0 ? (
            <Trans>{visibleSelected.length} selected</Trans>
          ) : (
            <Plural
              value={rows.length}
              one="# open requisition"
              other="# open requisitions"
            />
          )}
        </span>
        <HStack>
          <Button
            variant="secondary"
            isDisabled={visibleSelected.length === 0 || change.isPending}
            onClick={() => setDismissing(visibleSelected)}
          >
            <Trans>Dismiss</Trans>
          </Button>
          <Button
            isDisabled={visibleSelected.length === 0}
            isLoading={order.isPending}
            onClick={() =>
              submit(order, { action: "order", ids: visibleSelected })
            }
          >
            <Trans>Create POs</Trans>
          </Button>
        </HStack>
      </HStack>

      <Table>
        <Thead>
          <Tr>
            <Th className="w-8 pl-4 pr-0">
              <Checkbox
                isChecked={allSelected}
                onCheckedChange={(on) =>
                  setSelected(
                    on === true ? new Set(rows.map((row) => row.id)) : new Set()
                  )
                }
              />
            </Th>
            <Th className="px-2 whitespace-nowrap">
              <Trans>Part</Trans>
            </Th>
            <Th className="px-2 whitespace-nowrap text-right">
              <Trans>Quantity</Trans>
            </Th>
            <Th className="px-2 whitespace-nowrap">
              <Trans>Needed By</Trans>
            </Th>
            <Th className="px-2 whitespace-nowrap">
              <Trans>Requested By</Trans>
            </Th>
            <Th className="px-2 whitespace-nowrap">
              <Trans>Job</Trans>
            </Th>
            <Th className="px-2 whitespace-nowrap text-right">
              <Trans>On Hand</Trans>
            </Th>
            <Th className="px-2 whitespace-nowrap w-72">
              <Trans>Supplier</Trans>
            </Th>
            <Th className="pl-2 pr-4" />
          </Tr>
        </Thead>
        <Tbody>
          {rows.length === 0 && (
            <Tr>
              <Td
                colSpan={9}
                className="py-8 text-center text-muted-foreground"
              >
                <Trans>No open purchase requisitions</Trans>
              </Td>
            </Tr>
          )}
          {rows.map((row) => (
            <Tr key={row.id}>
              <Td className="w-8 pl-4 pr-0">
                <Checkbox
                  isChecked={selected.has(row.id)}
                  onCheckedChange={(on) => toggle(row.id, on === true)}
                />
              </Td>
              <Td className="px-2">
                <div className="flex flex-col min-w-0">
                  <span className="font-medium whitespace-nowrap">
                    {row.itemReadableId}
                  </span>
                  <span className="text-xs text-muted-foreground truncate max-w-44">
                    {row.itemName}
                  </span>
                </div>
              </Td>
              <Td className="px-2 whitespace-nowrap text-right tabular-nums">
                {formatQuantity(row.quantity)}{" "}
                <span className="text-muted-foreground">
                  {row.unitOfMeasureCode}
                </span>
              </Td>
              <Td
                className={cn(
                  "px-2 whitespace-nowrap",
                  row.neededBy < today && "text-red-500"
                )}
              >
                <div className="flex flex-col">
                  <span>{formatDate(row.neededBy)}</span>
                  {showLocation && (
                    <span className="max-w-32 truncate text-xs text-muted-foreground">
                      {row.locationName}
                    </span>
                  )}
                </div>
              </Td>
              <Td className="px-2">
                <div className="flex max-w-40 items-center gap-1.5 whitespace-nowrap">
                  <EmployeeAvatar
                    employeeId={row.requestedBy}
                    size="xxs"
                    withName={false}
                  />
                  <span className="min-w-0 truncate">
                    {row.requestedByName}
                  </span>
                  {row.note && <RequestNote note={row.note} />}
                </div>
              </Td>
              <Td className="px-2 whitespace-nowrap">
                {row.jobId && row.jobReadableId ? (
                  <Link
                    to={path.to.job(row.jobId)}
                    className="font-medium text-foreground hover:underline"
                  >
                    {row.jobReadableId}
                  </Link>
                ) : (
                  <span className="text-muted-foreground">—</span>
                )}
              </Td>
              <Td className="px-2 whitespace-nowrap text-right tabular-nums">
                <div className="flex flex-col items-end">
                  <span>{formatQuantity(row.quantityOnHand)}</span>
                  {row.quantityOnOrder > 0 && (
                    <OnOrder quantity={formatQuantity(row.quantityOnOrder)} />
                  )}
                </div>
              </Td>
              <Td className="px-2 w-72 max-w-72 py-1">
                <PurchaseRequisitionSupplierPicker
                  itemId={row.itemId}
                  value={row.supplierId}
                  options={row.suppliers}
                  draftPurchaseOrderReadableId={
                    row.draftPurchaseOrder?.purchaseOrderId ?? null
                  }
                  isDisabled={change.isPending}
                  onChange={(supplierId) =>
                    submit(change, {
                      action: "setSupplier",
                      ids: [row.id],
                      supplierId
                    })
                  }
                />
              </Td>
              <Td className="pl-2 pr-4">
                <HStack spacing={1} className="justify-end">
                  <Button
                    size="sm"
                    variant="secondary"
                    isDisabled={!row.supplierId || order.isPending}
                    onClick={() =>
                      submit(order, { action: "order", ids: [row.id] })
                    }
                  >
                    {row.draftPurchaseOrder ? (
                      <Trans>Add to PO</Trans>
                    ) : (
                      <Trans>Create PO</Trans>
                    )}
                  </Button>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <IconButton
                        aria-label={rowMenuLabel(row.itemReadableId)}
                        icon={<LuEllipsis />}
                        variant="ghost"
                        size="sm"
                      />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem
                        destructive
                        onClick={() => setDismissing([row.id])}
                      >
                        <DropdownMenuIcon icon={<LuBan />} />
                        <Trans>Dismiss</Trans>
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </HStack>
              </Td>
            </Tr>
          ))}
        </Tbody>
      </Table>

      <Modal
        open={dismissing !== null}
        onOpenChange={(open) => {
          if (!open) setDismissing(null);
        }}
      >
        <ModalContent>
          <ModalHeader>
            <ModalTitle>
              <Plural
                value={dismissing?.length ?? 0}
                one="Dismiss # requisition"
                other="Dismiss # requisitions"
              />
            </ModalTitle>
          </ModalHeader>
          <ModalBody>
            <Textarea
              value={reason}
              placeholder={t`Why won't this be ordered? The requester sees this.`}
              onChange={(event) => setReason(event.target.value)}
            />
          </ModalBody>
          <ModalFooter>
            <Button variant="secondary" onClick={() => setDismissing(null)}>
              <Trans>Cancel</Trans>
            </Button>
            <Button
              variant="destructive"
              isDisabled={reason.trim() === ""}
              onClick={() => {
                if (!dismissing) return;
                submit(change, {
                  action: "dismiss",
                  ids: dismissing,
                  reason: reason.trim()
                });
                setDismissing(null);
                setReason("");
                setSelected(new Set());
              }}
            >
              <Trans>Dismiss</Trans>
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
    </div>
  );
}

function OnOrder({ quantity }: { quantity: string }) {
  return (
    <span className="text-xs text-muted-foreground">
      <Trans>+{quantity} on order</Trans>
    </span>
  );
}

/** The requester's note, read on hover so the row stays one line. */
function RequestNote({ note }: { note: string }) {
  const { t } = useLingui();
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          role="img"
          aria-label={t`Note: ${note}`}
          className="flex text-muted-foreground"
        >
          <LuMessageSquareText className="size-3.5" />
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-xs whitespace-pre-wrap">
        {note}
      </TooltipContent>
    </Tooltip>
  );
}
