// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { toastServiceError, useAction } from "@carbon/query";
import {
  Button,
  Checkbox,
  FormControl,
  FormLabel,
  HStack,
  Modal,
  ModalBody,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  ScrollArea,
  toast,
  useMount,
  VStack
} from "@carbon/react";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { useFetcher } from "react-router";
import Select from "~/components/Select";
import type { PurchaseOrderLine } from "~/modules/purchasing/types";
import type {
  action as moveAction,
  loader as moveLoader
} from "~/routes/x+/purchase-order+/$orderId.move-lines";
import { path } from "~/utils/path";

type MovePurchaseOrderLinesModalProps = {
  purchaseOrderId: string;
  /** The order's lines; the dialog lists those with a job operation. */
  lines: PurchaseOrderLine[];
  /** The lines selected when the dialog opens. */
  initialLineIds?: string[];
  open: boolean;
  onClose: () => void;
};

const NEW_ORDER = "new";

/**
 * Moves outside processing lines to another Draft or Planned order of the
 * supplier, or to a new one. The lines keep their prices: Reprice on the
 * target shares the minimum.
 */
const MovePurchaseOrderLinesModal = ({
  open,
  onClose,
  ...props
}: MovePurchaseOrderLinesModalProps) => (
  <Modal
    open={open}
    onOpenChange={(next) => {
      if (!next) onClose();
    }}
  >
    <ModalContent size="large">
      <MovePurchaseOrderLinesBody onClose={onClose} {...props} />
    </ModalContent>
  </Modal>
);

function useMovedMessage() {
  const { t } = useLingui();
  return (count: number, order: string) =>
    t`${plural(count, {
      one: `Moved # line to ${order}`,
      other: `Moved # lines to ${order}`
    })}`;
}

const MovePurchaseOrderLinesBody = ({
  purchaseOrderId,
  lines,
  initialLineIds = [],
  onClose
}: Omit<MovePurchaseOrderLinesModalProps, "open">) => {
  const { t } = useLingui();
  const moved = useMovedMessage();
  const targets = useFetcher<typeof moveLoader>();
  useMount(() => {
    targets.load(path.to.purchaseOrderMoveLines(purchaseOrderId));
  });

  const outsideLines = lines.filter((line) => !!line.jobOperationId);
  const [selected, setSelected] = useState<string[]>(initialLineIds);
  const [target, setTarget] = useState<string>(NEW_ORDER);

  const toggle = (id: string) =>
    setSelected((prev) =>
      prev.includes(id) ? prev.filter((other) => other !== id) : [...prev, id]
    );

  const move = useAction<typeof moveAction>({
    onSuccess: (data) => {
      toast.success(moved(data.data?.moved ?? 0, data.data?.readableId ?? ""));
      onClose();
    },
    onError: toastServiceError
  });

  const onSubmit = () => {
    const formData = new FormData();
    for (const id of selected) formData.append("lineIds", id);
    if (target !== NEW_ORDER) formData.append("targetPurchaseOrderId", target);
    move.submit(formData, {
      method: "post",
      action: path.to.purchaseOrderMoveLines(purchaseOrderId)
    });
  };

  // Until the orders load, "New purchase order" is the only choice: a Move
  // then would make a new order where the user meant an existing one.
  const targetsLoaded = targets.data !== undefined && !targets.data.error;

  const jobOf = new Map(
    (targets.data?.data?.lines ?? []).map((line) => [
      line.id,
      line.jobReadableId
    ])
  );

  const options = [
    ...(targets.data?.data?.orders ?? []).map((order) => ({
      value: order.id,
      label: `${order.purchaseOrderId} · ${order.status}`
    })),
    { value: NEW_ORDER, label: t`New purchase order` }
  ];

  return (
    <>
      <ModalHeader>
        <ModalTitle>
          <Trans>Move Lines</Trans>
        </ModalTitle>
        <ModalDescription>
          <Trans>Lines keep their job, price and tax</Trans>
        </ModalDescription>
      </ModalHeader>
      <ModalBody>
        <VStack spacing={4} className="w-full">
          <ScrollArea className="max-h-[40dvh] w-full">
            <VStack spacing={2} className="w-full">
              {outsideLines.map((line) => {
                // Lines of several jobs for one part differ only by job.
                const name = [
                  line.itemReadableId ?? line.description ?? line.id,
                  jobOf.get(line.id!)
                ]
                  .filter(Boolean)
                  .join(" · ");
                return (
                  <HStack
                    key={line.id}
                    className="w-full justify-between p-3 border rounded-lg"
                  >
                    <HStack spacing={3} className="min-w-0">
                      <Checkbox
                        aria-label={t`Select ${name}`}
                        isChecked={selected.includes(line.id!)}
                        onCheckedChange={() => toggle(line.id!)}
                      />
                      <VStack spacing={0} className="min-w-0 items-start">
                        <span className="text-sm font-medium truncate">
                          {name}
                        </span>
                        <span className="text-xs text-muted-foreground truncate">
                          {line.jobOperationDescription}
                        </span>
                      </VStack>
                    </HStack>
                    <span className="text-xs text-muted-foreground tabular-nums">
                      {line.purchaseQuantity}
                    </span>
                  </HStack>
                );
              })}
            </VStack>
          </ScrollArea>
          <FormControl>
            <FormLabel>
              <Trans>Move to</Trans>
            </FormLabel>
            <Select
              aria-label={t`Move to`}
              value={target}
              options={options}
              onChange={(value) => setTarget((value as string) || NEW_ORDER)}
            />
          </FormControl>
          {targets.data?.error && (
            <p className="text-sm text-destructive">
              {targets.data.error.message}
            </p>
          )}
        </VStack>
      </ModalBody>
      <ModalFooter>
        <HStack>
          <Button variant="secondary" onClick={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Button
            isLoading={move.isPending}
            isDisabled={
              move.isPending || selected.length === 0 || !targetsLoaded
            }
            onClick={onSubmit}
          >
            <Trans>Move</Trans>
          </Button>
        </HStack>
      </ModalFooter>
    </>
  );
};

export default MovePurchaseOrderLinesModal;
