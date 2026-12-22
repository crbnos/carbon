// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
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
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { LuCheckCheck } from "react-icons/lu";
import { usePermissions } from "~/hooks";
import { useApprovePurchaseOrders } from "./useApprovePurchaseOrders";

type ApprovePurchaseOrdersDialogProps = {
  open: boolean;
  /** How many orders, or null for every matching row (count unknown). */
  count: number | null;
  /** The orders' readable ids, when known. */
  readableIds?: string[];
  onClose: () => void;
  onConfirm: () => void;
};

/** The confirmation before a bulk approval. */
export const ApprovePurchaseOrdersDialog = ({
  open,
  count,
  readableIds,
  onClose,
  onConfirm
}: ApprovePurchaseOrdersDialogProps) => {
  const { t } = useLingui();
  return (
    <Modal
      open={open}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <ModalContent>
        <ModalHeader>
          <ModalTitle>
            {count === null
              ? t`Approve every matching purchase order`
              : t`${plural(count, {
                  one: "Approve # purchase order",
                  other: "Approve # purchase orders"
                })}`}
          </ModalTitle>
        </ModalHeader>
        <ModalBody>
          <p className="text-sm text-muted-foreground mb-2">
            <Trans>
              Each order you can approve is released and its PDF stored. The
              rest are skipped. Suppliers are not emailed.
            </Trans>
          </p>
          {readableIds && readableIds.length > 0 && (
            <p className="text-sm font-mono">{readableIds.join(", ")}</p>
          )}
        </ModalBody>
        <ModalFooter>
          <Button variant="secondary" onClick={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Button
            onClick={() => {
              onConfirm();
              onClose();
            }}
          >
            <Trans>Approve</Trans>
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
};

type ApprovePurchaseOrdersButtonProps = {
  /** Orders waiting for the user's approval, with the request they saw. */
  purchaseOrders: {
    id: string;
    purchaseOrderId: string;
    approvalRequestId: string;
  }[];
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
    !permissions.has(Permissions.Purchasing.PurchaseOrders.Edit)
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
      <ApprovePurchaseOrdersDialog
        open={dialog.isOpen}
        count={count}
        readableIds={purchaseOrders.map((po) => po.purchaseOrderId)}
        onClose={dialog.onClose}
        onConfirm={() =>
          approve(
            purchaseOrders.map((po) => po.id),
            {
              approvalRequestIds: purchaseOrders.map(
                (po) => po.approvalRequestId
              )
            }
          )
        }
      />
    </>
  );
};

export default ApprovePurchaseOrdersButton;
