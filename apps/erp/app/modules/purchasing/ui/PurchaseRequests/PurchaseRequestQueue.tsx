// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useAction } from "@carbon/query";
import {
  Button,
  Checkbox,
  Combobox,
  HStack,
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
  toast,
  Tr
} from "@carbon/react";
import { formatDate } from "@carbon/utils/date";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMemo, useState } from "react";
import { Link } from "react-router";
import { Hyperlink } from "~/components";
import Money from "~/components/Money";
import { useCompanyToday, useQuantityFormatter } from "~/hooks";
import { useBaseCurrency } from "~/hooks/useCurrencyFormatter";
import type {
  PurchaseRequestQueueRow,
  PurchaseRequestSupplierOption
} from "~/modules/purchasing/purchasing.service";
import { path } from "~/utils/path";

type QueueAction =
  | { action: "order"; ids: string[] }
  | { action: "setSupplier"; ids: string[]; supplierId: string }
  | { action: "dismiss"; ids: string[]; reason: string };

type OrderResult = {
  ordered: { requestId: string; purchaseOrderId: string }[];
  purchaseOrders: { id: string; purchaseOrderId: string }[];
  refused: { id: string; message: string }[];
  alreadyHandled: string[];
};

export default function PurchaseRequestQueue({
  rows
}: {
  rows: PurchaseRequestQueueRow[];
}) {
  const { t } = useLingui();
  const today = useCompanyToday();
  const formatQuantity = useQuantityFormatter();
  const baseCurrency = useBaseCurrency();
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [dismissing, setDismissing] = useState<string[] | null>(null);
  const [reason, setReason] = useState("");

  // Requests ordered or dismissed leave the list on revalidation; drop them
  // from the selection as they go.
  const visibleSelected = useMemo(
    () => rows.filter((row) => selected.has(row.id)).map((row) => row.id),
    [rows, selected]
  );

  const order = useAction<OrderResult>({
    onSuccess: (data) => {
      if (!("ordered" in data)) return;
      const pos = data.purchaseOrders.map((po) => po.purchaseOrderId);
      if (data.ordered.length > 0) {
        toast.success(
          t`Ordered ${data.ordered.length} request(s) on ${pos.join(", ")}`
        );
      }
      for (const refusal of data.refused) toast.error(refusal.message);
      if (data.alreadyHandled.length > 0) {
        toast.info(
          t`${data.alreadyHandled.length} request(s) were already handled`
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
      action: path.to.purchaseRequests,
      encType: "application/json"
    });

  const toggle = (id: string, on: boolean) =>
    setSelected((current) => {
      const next = new Set(current);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  const allSelected = rows.length > 0 && visibleSelected.length === rows.length;

  return (
    <div className="flex flex-col gap-2 w-full">
      <HStack className="w-full justify-between px-4 py-2 border-b border-border">
        <span className="text-sm text-muted-foreground">
          {visibleSelected.length > 0 ? (
            <Trans>{visibleSelected.length} selected</Trans>
          ) : (
            <Trans>{rows.length} open request(s)</Trans>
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
            <Th className="w-8">
              <Checkbox
                isChecked={allSelected}
                onCheckedChange={(on) =>
                  setSelected(
                    on === true ? new Set(rows.map((row) => row.id)) : new Set()
                  )
                }
              />
            </Th>
            <Th>
              <Trans>Part</Trans>
            </Th>
            <Th>
              <Trans>Quantity</Trans>
            </Th>
            <Th>
              <Trans>Needed By</Trans>
            </Th>
            <Th>
              <Trans>Requested By</Trans>
            </Th>
            <Th>
              <Trans>Stock</Trans>
            </Th>
            <Th className="min-w-[240px]">
              <Trans>Supplier</Trans>
            </Th>
            <Th />
          </Tr>
        </Thead>
        <Tbody>
          {rows.length === 0 && (
            <Tr>
              <Td
                colSpan={8}
                className="py-8 text-center text-muted-foreground"
              >
                <Trans>No open purchase requests</Trans>
              </Td>
            </Tr>
          )}
          {rows.map((row) => (
            <Tr key={row.id}>
              <Td>
                <Checkbox
                  isChecked={selected.has(row.id)}
                  onCheckedChange={(on) => toggle(row.id, on === true)}
                />
              </Td>
              <Td>
                <div className="flex flex-col min-w-0">
                  <span className="font-medium whitespace-nowrap">
                    {row.itemReadableId}
                  </span>
                  <span className="text-xs text-muted-foreground truncate max-w-[240px]">
                    {row.itemName}
                  </span>
                </div>
              </Td>
              <Td className="whitespace-nowrap">
                {formatQuantity(row.quantity)} {row.unitOfMeasureCode}
              </Td>
              <Td
                className={
                  row.neededBy < today
                    ? "text-red-500 whitespace-nowrap"
                    : "whitespace-nowrap"
                }
              >
                {formatDate(row.neededBy)}
              </Td>
              <Td>
                <div className="flex flex-col min-w-0">
                  <span className="whitespace-nowrap">
                    {row.requestedByName}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {[row.locationName, row.jobReadableId]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                  {row.note && (
                    <span className="text-xs text-muted-foreground italic truncate max-w-[240px]">
                      {row.note}
                    </span>
                  )}
                </div>
              </Td>
              <Td className="whitespace-nowrap text-xs">
                <div>
                  <Trans>{formatQuantity(row.quantityOnHand)} on hand</Trans>
                </div>
                <div className="text-muted-foreground">
                  <Trans>{formatQuantity(row.quantityOnOrder)} on order</Trans>
                </div>
              </Td>
              <Td>
                {row.suppliers.length > 0 ? (
                  <Combobox
                    size="sm"
                    value={row.supplierId ?? undefined}
                    options={row.suppliers.map((option) => ({
                      value: option.supplierId,
                      label: supplierLabel(option, baseCurrency)
                    }))}
                    placeholder={t`Choose supplier`}
                    onChange={(supplierId) => {
                      if (!supplierId || supplierId === row.supplierId) return;
                      submit(change, {
                        action: "setSupplier",
                        ids: [row.id],
                        supplierId
                      });
                    }}
                  />
                ) : (
                  <span className="text-xs text-muted-foreground">
                    {row.supplierName ?? (
                      <Trans>
                        No supplier parts —{" "}
                        <Link
                          className="underline"
                          to={path.to.partPurchasing(row.itemId)}
                        >
                          add one
                        </Link>
                      </Trans>
                    )}
                  </span>
                )}
                {row.draftPurchaseOrderId && (
                  <div className="mt-1 text-xs text-muted-foreground">
                    <Trans>Draft</Trans>{" "}
                    <Hyperlink
                      to={path.to.purchaseOrder(row.draftPurchaseOrderId)}
                    >
                      {row.draftPurchaseOrderReadableId}
                    </Hyperlink>
                  </div>
                )}
              </Td>
              <Td>
                <HStack spacing={1}>
                  <Button
                    size="sm"
                    variant="secondary"
                    isDisabled={!row.supplierId || order.isPending}
                    onClick={() =>
                      submit(order, { action: "order", ids: [row.id] })
                    }
                  >
                    {row.draftPurchaseOrderId ? (
                      <Trans>Add to PO</Trans>
                    ) : (
                      <Trans>Create PO</Trans>
                    )}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setDismissing([row.id])}
                  >
                    <Trans>Dismiss</Trans>
                  </Button>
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
              <Trans>Dismiss {dismissing?.length ?? 0} request(s)</Trans>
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

function supplierLabel(
  option: PurchaseRequestSupplierOption,
  baseCurrency: string
) {
  return (
    <span className="whitespace-nowrap">
      {option.preferred ? "★ " : ""}
      {option.name}
      {option.unitPrice !== null && (
        <span className="text-muted-foreground">
          {" · "}
          <Money
            value={option.unitPrice}
            currency={option.currencyCode ?? baseCurrency}
            rate
          />
          {option.supplierUnitOfMeasureCode &&
            `/${option.supplierUnitOfMeasureCode}`}
        </span>
      )}
    </span>
  );
}
