// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { equals } from "@carbon/database/precision";
import { toastServiceError, useAction } from "@carbon/query";
import {
  Button,
  HStack,
  Modal,
  ModalBody,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  ScrollArea,
  Table,
  Tbody,
  Td,
  Th,
  Thead,
  Tr,
  toast,
  useMount
} from "@carbon/react";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { Fragment } from "react";
import { useFetcher } from "react-router";
import Money from "~/components/Money";
import { useBaseCurrency } from "~/hooks";
import type {
  action as repriceAction,
  loader as repriceLoader
} from "~/routes/x+/purchase-order+/$orderId.reprice";
import { path } from "~/utils/path";

type RepriceOutsideProcessingModalProps = {
  purchaseOrderId: string;
  currencyCode?: string | null;
  open: boolean;
  onClose: () => void;
};

/**
 * Shows each process's outside processing lines priced together, with one
 * minimum for the process, and writes those prices on confirm.
 */
const RepriceOutsideProcessingModal = ({
  open,
  onClose,
  ...props
}: RepriceOutsideProcessingModalProps) => (
  <Modal
    open={open}
    onOpenChange={(next) => {
      if (!next) onClose();
    }}
  >
    <ModalContent size="xlarge">
      <RepriceOutsideProcessingBody onClose={onClose} {...props} />
    </ModalContent>
  </Modal>
);

function useRepricedMessage() {
  const { t } = useLingui();
  return (count: number) =>
    t`${plural(count, { one: "Repriced # line", other: "Repriced # lines" })}`;
}

const RepriceOutsideProcessingBody = ({
  purchaseOrderId,
  currencyCode,
  onClose
}: Omit<RepriceOutsideProcessingModalProps, "open">) => {
  const repriced = useRepricedMessage();
  const baseCurrency = useBaseCurrency();
  const currency = currencyCode ?? baseCurrency;
  const preview = useFetcher<typeof repriceLoader>();
  const load = () =>
    preview.load(path.to.purchaseOrderReprice(purchaseOrderId));
  useMount(load);

  const groups = preview.data?.data?.groups ?? [];
  const lines = groups.flatMap((group) => group.lines);
  const changes = lines.filter(
    (line) => !equals(line.currentUnitPrice, line.newUnitPrice)
  ).length;

  const reprice = useAction<typeof repriceAction>({
    // The preview reloads after the save, so it no longer shows what changed:
    // count what the server wrote.
    onSuccess: (data) => {
      toast.success(repriced(data.data?.updated ?? 0));
      onClose();
    },
    onError: (data) => {
      toastServiceError(data);
      load();
    }
  });

  const onSubmit = () => {
    const formData = new FormData();
    formData.append(
      "lines",
      JSON.stringify(
        lines.map((line) => ({
          id: line.id,
          supplierUnitPrice: line.newUnitPrice
        }))
      )
    );
    reprice.submit(formData, {
      method: "post",
      action: path.to.purchaseOrderReprice(purchaseOrderId)
    });
  };

  const isLoading = preview.state !== "idle" && !preview.data;

  return (
    <>
      <ModalHeader>
        <ModalTitle>
          <Trans>Reprice Outside Processing</Trans>
        </ModalTitle>
        <ModalDescription>
          <Trans>One minimum for each process on this order</Trans>
        </ModalDescription>
      </ModalHeader>
      <ModalBody>
        {isLoading ? (
          <p className="text-sm text-muted-foreground py-6 text-center">
            <Trans>Loading prices...</Trans>
          </p>
        ) : preview.data?.error ? (
          <p className="text-sm text-destructive py-6 text-center">
            {preview.data.error.message}
          </p>
        ) : lines.length === 0 ? (
          <p className="text-sm text-muted-foreground py-6 text-center">
            <Trans>No outside processing lines</Trans>
          </p>
        ) : (
          <ScrollArea className="max-h-[55dvh] w-full">
            <Table>
              <Thead>
                <Tr>
                  <Th>
                    <Trans>Job</Trans>
                  </Th>
                  <Th className="text-right">
                    <Trans>Quantity</Trans>
                  </Th>
                  <Th className="text-right">
                    <Trans>Unit price</Trans>
                  </Th>
                  <Th className="text-right">
                    <Trans>New unit price</Trans>
                  </Th>
                </Tr>
              </Thead>
              <Tbody>
                {groups.map((group) => (
                  <Fragment key={group.processId}>
                    <Tr className="bg-muted/40">
                      <Td className="font-medium">{group.processName}</Td>
                      <Td colSpan={3} className="text-right text-xs">
                        <span className="text-muted-foreground">
                          <Trans>Base</Trans>{" "}
                        </span>
                        <Money value={group.baseTotal} currency={currency} />
                        <span className="text-muted-foreground">
                          {" · "}
                          <Trans>Minimum</Trans>{" "}
                        </span>
                        <Money value={group.minimum} currency={currency} />
                        <span className="text-muted-foreground">
                          {" · "}
                          <Trans>Total</Trans>{" "}
                        </span>
                        <Money value={group.total} currency={currency} />
                      </Td>
                    </Tr>
                    {group.lines.map((line) => (
                      <Tr key={line.id}>
                        <Td>{line.jobReadableId ?? "—"}</Td>
                        <Td className="text-right tabular-nums">
                          {line.purchaseQuantity}
                        </Td>
                        <Td className="text-right tabular-nums">
                          <Money
                            value={line.currentUnitPrice}
                            currency={currency}
                            rate
                          />
                        </Td>
                        <Td className="text-right tabular-nums font-medium">
                          <Money
                            value={line.newUnitPrice}
                            currency={currency}
                            rate
                          />
                        </Td>
                      </Tr>
                    ))}
                  </Fragment>
                ))}
              </Tbody>
            </Table>
          </ScrollArea>
        )}
      </ModalBody>
      <ModalFooter>
        <HStack>
          <Button variant="secondary" onClick={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Button
            isLoading={reprice.isPending}
            isDisabled={reprice.isPending || isLoading || changes === 0}
            onClick={onSubmit}
          >
            <Trans>Reprice</Trans>
          </Button>
        </HStack>
      </ModalFooter>
    </>
  );
};

export default RepriceOutsideProcessingModal;
