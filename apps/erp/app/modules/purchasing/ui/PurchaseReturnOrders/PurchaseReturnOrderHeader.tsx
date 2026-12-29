// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import {
  Button,
  DropdownMenuIcon,
  DropdownMenuItem,
  MENU_ITEM_SHORTCUTS,
  useDisclosure
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import {
  LuCheckCheck,
  LuCircleStop,
  LuCreditCard,
  LuFile,
  LuFilePen,
  LuGitCompare,
  LuLoaderCircle,
  LuTrash,
  LuTruck
} from "react-icons/lu";
import {
  Link,
  useFetcher,
  useNavigation,
  useParams,
  useSubmit
} from "react-router";
import { useDocumentEditModal } from "~/components/DocumentEditModal";
import { usePanels } from "~/components/Layout";
import { RecordAction, RecordHeader } from "~/components/Layout/RecordHeader";
import Confirm from "~/components/Modals/Confirm/Confirm";
import ConfirmDelete from "~/components/Modals/ConfirmDelete";
import { usePermissions, useRouteData } from "~/hooks";
import { path } from "~/utils/path";
import PurchaseReturnOrderCreditModal from "./PurchaseReturnOrderCreditModal";
import PurchaseReturnOrderStatus from "./PurchaseReturnOrderStatus";
import type { PurchaseReturnOrder, PurchaseReturnOrderLine } from "./types";

const PurchaseReturnOrderHeader = () => {
  const { t } = useLingui();
  const { id } = useParams();
  if (!id) throw new Error("id not found");
  const documentEdit = useDocumentEditModal("purchaseReturnOrder", id);

  const { toggleExplorer, toggleProperties } = usePanels();

  const routeData = useRouteData<{
    purchaseReturnOrder: PurchaseReturnOrder;
    lines: PurchaseReturnOrderLine[];
  }>(path.to.purchaseReturnOrder(id));

  if (!routeData?.purchaseReturnOrder) {
    throw new Error("Failed to load purchase return order");
  }

  const permissions = usePermissions();
  const purchaseReturnOrder = routeData.purchaseReturnOrder;
  const status = purchaseReturnOrder.status;

  const replacementFetcher = useFetcher<{ success: boolean }>();
  const statusFetcher = useFetcher<{ success: boolean }>();
  const submit = useSubmit();
  const navigation = useNavigation();
  const isCreatingDocument = navigation.state !== "idle";

  // Credit is capped at shipped quantity — the button is useless before
  // anything has been shipped back.
  const hasShippedQuantity = routeData.lines.some(
    (line) => Number(line.quantityShipped) > 0
  );

  // Same pattern as the PO header's ship: POST the source document to the
  // shipment create route, which drafts the shipment and redirects into it.
  const ship = () => {
    const formData = new FormData();
    formData.set("sourceDocument", "Purchase Return Order");
    formData.set("sourceDocumentId", id);
    submit(formData, { method: "post", action: path.to.newShipment });
  };

  const confirmDisclosure = useDisclosure();
  const cancelDisclosure = useDisclosure();
  const deleteDisclosure = useDisclosure();
  const creditDisclosure = useDisclosure();

  const canUpdate = permissions.has(Permissions.Purchasing.Returns.Edit);

  const statusBadge = <PurchaseReturnOrderStatus status={status} />;
  const menuItems = (
    <>
      <DropdownMenuItem
        disabled={
          !["Confirmed", "Cancelled"].includes(status ?? "") ||
          statusFetcher.state !== "idle" ||
          !canUpdate
        }
        onClick={() => {
          statusFetcher.submit(
            { status: "Draft" },
            {
              method: "post",
              action: path.to.purchaseReturnOrderStatus(id)
            }
          );
        }}
      >
        <DropdownMenuIcon icon={<LuLoaderCircle />} />
        <Trans>Reopen</Trans>
      </DropdownMenuItem>
      <DropdownMenuItem
        shortcut={MENU_ITEM_SHORTCUTS.delete}
        destructive
        disabled={
          !["Draft", "Cancelled"].includes(status ?? "") ||
          !permissions.has(Permissions.Purchasing.Returns.Full) ||
          !permissions.is("employee")
        }
        onClick={deleteDisclosure.onOpen}
      >
        <DropdownMenuIcon icon={<LuTrash />} />
        <Trans>Delete Supplier Return</Trans>
      </DropdownMenuItem>
    </>
  );
  return (
    <>
      <RecordHeader
        title={purchaseReturnOrder.purchaseReturnOrderId}
        titleTo={path.to.purchaseReturnOrderDetails(id)}
        copyValue={purchaseReturnOrder.purchaseReturnOrderId ?? ""}
        menu={menuItems}
        status={statusBadge}
        onToggleExplorer={toggleExplorer}
        onToggleProperties={toggleProperties}
        actions={
          <>
            {status !== "Draft" && (
              <RecordAction slot="overflow">
                <Button leftIcon={<LuFile />} variant="secondary" asChild>
                  <a
                    target="_blank"
                    href={path.to.file.purchaseReturnOrder(id)}
                    rel="noreferrer"
                  >
                    <Trans>PDF</Trans>
                  </a>
                </Button>
              </RecordAction>
            )}
            {documentEdit.canEdit && (
              <RecordAction slot="overflow">
                <Button
                  leftIcon={<LuFilePen />}
                  variant="secondary"
                  onClick={documentEdit.openEditor}
                >
                  <Trans>Edit document</Trans>
                </Button>
              </RecordAction>
            )}

            {status === "Draft" && (
              <RecordAction slot="primary">
                <Button
                  leftIcon={<LuCheckCheck />}
                  variant="primary"
                  isDisabled={routeData.lines.length === 0 || !canUpdate}
                  onClick={confirmDisclosure.onOpen}
                >
                  <Trans>Confirm</Trans>
                </Button>
              </RecordAction>
            )}

            {["Draft", "To Ship"].includes(status ?? "") && (
              <RecordAction slot="overflow">
                <Button
                  variant="secondary"
                  leftIcon={<LuCircleStop />}
                  isDisabled={!canUpdate}
                  onClick={cancelDisclosure.onOpen}
                >
                  <Trans>Cancel</Trans>
                </Button>
              </RecordAction>
            )}

            {status === "To Ship" && (
              <RecordAction slot="primary">
                <Button
                  variant="primary"
                  leftIcon={<LuTruck />}
                  isDisabled={
                    isCreatingDocument ||
                    !permissions.has(Permissions.Inventory.Shipments.Create)
                  }
                  onClick={ship}
                >
                  <Trans>Ship</Trans>
                </Button>
              </RecordAction>
            )}

            {!["Draft", "Cancelled"].includes(status ?? "") && (
              <>
                {hasShippedQuantity && (
                  <RecordAction slot="overflow">
                    <Button
                      leftIcon={<LuCreditCard />}
                      variant="secondary"
                      isDisabled={
                        !permissions.has(
                          Permissions.Invoicing.SupplierCredits.Create
                        )
                      }
                      onClick={creditDisclosure.onOpen}
                    >
                      <Trans>Issue Credit</Trans>
                    </Button>
                  </RecordAction>
                )}

                {purchaseReturnOrder.replacementPurchaseOrderId ? (
                  <RecordAction slot="overflow">
                    <Button
                      leftIcon={<LuGitCompare />}
                      variant="secondary"
                      asChild
                    >
                      <Link
                        to={path.to.purchaseOrder(
                          purchaseReturnOrder.replacementPurchaseOrderId
                        )}
                      >
                        <Trans>Replacement Order</Trans>
                      </Link>
                    </Button>
                  </RecordAction>
                ) : (
                  <RecordAction slot="overflow">
                    <Button
                      leftIcon={<LuGitCompare />}
                      variant="secondary"
                      isLoading={replacementFetcher.state !== "idle"}
                      isDisabled={
                        replacementFetcher.state !== "idle" ||
                        !permissions.has(Permissions.Purchasing.Returns.Create)
                      }
                      onClick={() => {
                        replacementFetcher.submit(null, {
                          method: "post",
                          action: path.to.purchaseReturnOrderReplacement(id)
                        });
                      }}
                    >
                      <Trans>Create Replacement</Trans>
                    </Button>
                  </RecordAction>
                )}
              </>
            )}
          </>
        }
      />

      <Confirm
        action={path.to.purchaseReturnOrderConfirm(id)}
        title={t`Confirm ${purchaseReturnOrder.purchaseReturnOrderId}`}
        text={t`Are you sure you want to confirm this supplier return? Confirming authorizes the goods on the lines to be shipped back to the supplier.`}
        confirmText={t`Confirm`}
        isOpen={confirmDisclosure.isOpen}
        onCancel={confirmDisclosure.onClose}
        onSubmit={confirmDisclosure.onClose}
      />

      <Confirm
        action={path.to.purchaseReturnOrderStatus(id)}
        title={t`Cancel ${purchaseReturnOrder.purchaseReturnOrderId}`}
        text={t`Are you sure you want to cancel this supplier return? This releases the authorized quantities back to the source documents.`}
        confirmText={t`Cancel Return`}
        confirmVariant="destructive"
        isOpen={cancelDisclosure.isOpen}
        onCancel={cancelDisclosure.onClose}
        onSubmit={cancelDisclosure.onClose}
      >
        <input type="hidden" name="status" value="Cancelled" />
      </Confirm>

      <ConfirmDelete
        action={path.to.deletePurchaseReturnOrder(id)}
        isOpen={deleteDisclosure.isOpen}
        name={purchaseReturnOrder.purchaseReturnOrderId!}
        text={t`Are you sure you want to delete ${purchaseReturnOrder.purchaseReturnOrderId!}? This cannot be undone.`}
        onCancel={() => {
          deleteDisclosure.onClose();
        }}
        onSubmit={() => {
          deleteDisclosure.onClose();
        }}
      />

      <PurchaseReturnOrderCreditModal
        currencyCode={purchaseReturnOrder.currencyCode}
        open={creditDisclosure.isOpen}
        onClose={creditDisclosure.onClose}
      />
      {documentEdit.modal}
    </>
  );
};

export default PurchaseReturnOrderHeader;
