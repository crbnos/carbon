// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getPurchaseOrderDisplayId } from "@carbon/documents/utils";
import { ValidatedForm } from "@carbon/form";
import {
  Alert,
  AlertTitle,
  Button,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  toast,
  VStack
} from "@carbon/react";
import { getTestId } from "@carbon/testing";
import { Trans, useLingui } from "@lingui/react/macro";
import { useState } from "react";
import type { FetcherWithComponents } from "react-router";
import { useParams } from "react-router";
import AttachmentsList, {
  type ResolvedAttachmentItem
} from "~/components/AttachmentsList";
import {
  EmailRecipients,
  SelectControlled,
  SupplierContact
} from "~/components/Form";
import { useIntegrations } from "~/hooks/useIntegrations";
import { path } from "~/utils/path";
import { purchaseOrderFinalizeValidator } from "../../purchasing.models";
import type { PurchaseOrder } from "../../types";
import { useSupplierInteractionDocuments } from "../SupplierInteraction/SupplierInteractionDocuments";

type PurchaseOrderFinalizeModalProps = {
  purchaseOrder?: PurchaseOrder;
  /** The order to finalize when the modal is opened away from its own page
   *  (the planning pages); the route's `orderId` otherwise. */
  purchaseOrderId?: string;
  fetcher: FetcherWithComponents<unknown>;
  open?: boolean;
  onClose: () => void;
  defaultCc?: string[];
  resolvedAttachments?: ResolvedAttachmentItem[];
  /** Why this order cannot be finalized yet. It disables the Finalize button. */
  refusal?: string | null;
};

const PurchaseOrderFinalizeModal = ({
  open = true,
  onClose,
  ...props
}: PurchaseOrderFinalizeModalProps) => (
  <Modal
    open={open}
    onOpenChange={(open) => {
      if (!open) {
        onClose();
      }
    }}
  >
    <ModalContent data-testid={getTestId("dialog", "purchaseOrder.finalize")}>
      <PurchaseOrderFinalizeBody onClose={onClose} {...props} />
    </ModalContent>
  </Modal>
);

const PurchaseOrderFinalizeBody = ({
  purchaseOrder,
  purchaseOrderId,
  onClose,
  fetcher,
  defaultCc = [],
  resolvedAttachments = [],
  refusal = null
}: Omit<PurchaseOrderFinalizeModalProps, "open">) => {
  const params = useParams();
  const orderId = purchaseOrderId ?? params.orderId;
  if (!orderId) throw new Error("orderId not found");

  const { t } = useLingui();
  const interactionId = purchaseOrder?.supplierInteractionId;
  const { upload, isUploading } = useSupplierInteractionDocuments({
    id: orderId,
    interactionId: interactionId ?? "",
    type: "Purchase Order"
  });
  const onUpload = (files: File[]) => {
    if (interactionId) void upload(files);
    else toast.error(t`Cannot upload — supplier interaction not yet created`);
  };
  const integrations = useIntegrations();
  const canEmail = integrations.has("email");

  const [notificationType, setNotificationType] = useState(
    canEmail ? "Email" : "Download"
  );
  const [contactMissingEmail, setContactMissingEmail] = useState(false);

  return (
    <ValidatedForm
      method="post"
      validator={purchaseOrderFinalizeValidator}
      action={path.to.purchaseOrderFinalize(orderId)}
      onSubmit={onClose}
      defaultValues={{
        notification: notificationType as "Email" | "None",
        supplierContact: purchaseOrder?.supplierContactId ?? undefined,
        cc: defaultCc
      }}
      fetcher={fetcher}
    >
      <ModalHeader>
        <ModalTitle>{`Finalize ${getPurchaseOrderDisplayId(
          purchaseOrder
        )}`}</ModalTitle>
      </ModalHeader>
      <ModalBody>
        <VStack spacing={4}>
          {refusal && (
            <Alert variant="destructive">
              <AlertTitle>{refusal}</AlertTitle>
            </Alert>
          )}
          <p className="text-sm text-muted-foreground">
            Are you sure you want to finalize the purchase order? Finalizing the
            order will affect on order quantities used to calculate supply and
            demand.
          </p>
          {canEmail && (
            <SelectControlled
              label={t`Send Via`}
              name="notification"
              options={[
                {
                  label: t`None`,
                  value: "None"
                },
                {
                  label: t`Email`,
                  value: "Email"
                }
              ]}
              value={notificationType}
              onChange={(t) => {
                if (t) setNotificationType(t.value);
              }}
            />
          )}
          {notificationType === "Email" && (
            <>
              <SupplierContact
                isOptional={false}
                name="supplierContact"
                supplier={purchaseOrder?.supplierId ?? undefined}
                warnIfNoEmail
                onMissingEmailChange={setContactMissingEmail}
              />
              <EmailRecipients
                name="cc"
                label={t`CC`}
                type="supplier"
                helperText={t`Type an email and press Enter to add an external recipient`}
              />
              <AttachmentsList
                onUpload={onUpload}
                isUploading={isUploading}
                attachments={resolvedAttachments}
              />
            </>
          )}
        </VStack>
      </ModalBody>
      <ModalFooter>
        <Button variant="secondary" onClick={onClose}>
          <Trans>Cancel</Trans>
        </Button>
        <Button
          data-testid={getTestId("action", "submit")}
          type="submit"
          isDisabled={
            !!refusal || (notificationType === "Email" && contactMissingEmail)
          }
        >
          <Trans>Finalize</Trans>
        </Button>
      </ModalFooter>
    </ValidatedForm>
  );
};

export default PurchaseOrderFinalizeModal;
