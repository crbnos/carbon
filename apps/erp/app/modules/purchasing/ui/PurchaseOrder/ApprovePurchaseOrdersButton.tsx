// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  Button,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  useDisclosure
} from "@carbon/react";
import { Trans } from "@lingui/react/macro";
import { LuCheckCheck } from "react-icons/lu";
import { usePermissions } from "~/hooks";
import { useApprovePurchaseOrders } from "./useApprovePurchaseOrders";

type ApprovePurchaseOrdersButtonProps = {
  /** Orders waiting for the user's approval. */
  purchaseOrders: { id: string; purchaseOrderId: string }[];
};

/** Approves every listed order after one confirmation. */
const ApprovePurchaseOrdersButton = ({
  purchaseOrders
}: ApprovePurchaseOrdersButtonProps) => {
  const permissions = usePermissions();
  const dialog = useDisclosure();
  const { approve, isPending } = useApprovePurchaseOrders();
  const count = purchaseOrders.length;

  if (
    count === 0 ||
    !permissions.has({ "purchasing.purchaseOrders": "Edit" })
  ) {
    return null;
  }

  return (
    <>
      <Button
        leftIcon={<LuCheckCheck />}
        variant="secondary"
        isLoading={isPending}
        isDisabled={isPending}
        onClick={dialog.onOpen}
      >
        <Trans>Approve all ({count})</Trans>
      </Button>
      <Modal
        open={dialog.isOpen}
        onOpenChange={(open) => {
          if (!open) dialog.onClose();
        }}
      >
        <ModalContent>
          <ModalHeader>
            <ModalTitle>
              <Trans>Approve {count} purchase orders</Trans>
            </ModalTitle>
          </ModalHeader>
          <ModalBody>
            <p className="text-sm text-muted-foreground mb-2">
              <Trans>
                Each order is released and its PDF stored. Suppliers are not
                emailed.
              </Trans>
            </p>
            <p className="text-sm font-mono">
              {purchaseOrders.map((po) => po.purchaseOrderId).join(", ")}
            </p>
          </ModalBody>
          <ModalFooter>
            <Button variant="secondary" onClick={dialog.onClose}>
              <Trans>Cancel</Trans>
            </Button>
            <Button
              onClick={() => {
                approve(purchaseOrders.map((po) => po.id));
                dialog.onClose();
              }}
            >
              <Trans>Approve</Trans>
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
    </>
  );
};

export default ApprovePurchaseOrdersButton;
