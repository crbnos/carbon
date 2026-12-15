// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { ApprovalDecision } from "@carbon/ee/approvals";
import { Hidden, ValidatedForm } from "@carbon/form";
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
  VStack
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { useState } from "react";
import type { FetcherWithComponents } from "react-router";
import { useParams } from "react-router";
import {
  EmailRecipients,
  SelectControlled,
  SupplierContact
} from "~/components/Form";
import { useIntegrations } from "~/hooks/useIntegrations";
import { path } from "~/utils/path";
import { purchaseOrderApprovalValidator } from "../../purchasing.models";
import type { PurchaseOrder } from "../../types";

type PurchaseOrderApprovalModalProps = {
  purchaseOrder?: PurchaseOrder;
  approvalRequestId: string;
  decision: ApprovalDecision;
  fetcher: FetcherWithComponents<unknown>;
  open?: boolean;
  onClose: () => void;
  defaultCc?: string[];
  /** Why the order cannot be approved, shown before the approver submits. */
  refusal?: string | null;
};

const PurchaseOrderApprovalModal = ({
  open = true,
  onClose,
  ...props
}: PurchaseOrderApprovalModalProps) => (
  <Modal
    open={open}
    onOpenChange={(open) => {
      if (!open) {
        onClose();
      }
    }}
  >
    <ModalContent>
      <PurchaseOrderApprovalBody onClose={onClose} {...props} />
    </ModalContent>
  </Modal>
);

const PurchaseOrderApprovalBody = ({
  purchaseOrder,
  approvalRequestId,
  decision,
  onClose,
  fetcher,
  defaultCc = [],
  refusal = null
}: Omit<PurchaseOrderApprovalModalProps, "open">) => {
  const { orderId } = useParams();
  if (!orderId) throw new Error("orderId not found");

  const { t } = useLingui();
  const integrations = useIntegrations();
  const canEmail = integrations.has("email");
  const isApproving = decision === "Approved";

  const [notificationType, setNotificationType] = useState(
    canEmail && isApproving ? "Email" : "None"
  );
  const [contactMissingEmail, setContactMissingEmail] = useState(false);

  return (
    <ValidatedForm
      method="post"
      validator={purchaseOrderApprovalValidator}
      action={path.to.purchaseOrder(orderId)}
      onSubmit={onClose}
      defaultValues={{
        approvalRequestId,
        decision,
        notification: notificationType as "Email" | "None",
        supplierContact: purchaseOrder?.supplierContactId ?? undefined,
        cc: defaultCc
      }}
      fetcher={fetcher}
    >
      <ModalHeader>
        <ModalTitle>
          {isApproving ? "Approve" : "Reject"} {purchaseOrder?.purchaseOrderId}
        </ModalTitle>
      </ModalHeader>
      <ModalBody>
        <Hidden name="approvalRequestId" />
        <Hidden name="decision" />
        <VStack spacing={4}>
          {isApproving && refusal && (
            <Alert variant="destructive">
              <AlertTitle>{refusal}</AlertTitle>
            </Alert>
          )}
          <p className="text-sm text-muted-foreground">
            {isApproving
              ? "Are you sure you want to approve this purchase order? This will allow the order to proceed."
              : "Are you sure you want to reject this purchase order? The requester will be notified."}
          </p>
          {isApproving && canEmail && (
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
          {isApproving && notificationType === "Email" && (
            <>
              <SupplierContact
                name="supplierContact"
                supplier={purchaseOrder?.supplierId ?? undefined}
                warnIfNoEmail
                onMissingEmailChange={setContactMissingEmail}
              />
              <EmailRecipients name="cc" label={t`CC`} type="employee" />
            </>
          )}
        </VStack>
      </ModalBody>
      <ModalFooter>
        <Button variant="secondary" onClick={onClose}>
          <Trans>Cancel</Trans>
        </Button>
        <Button
          type="submit"
          variant={isApproving ? "primary" : "destructive"}
          isDisabled={
            isApproving &&
            (!!refusal || (notificationType === "Email" && contactMissingEmail))
          }
        >
          {isApproving ? "Approve" : "Reject"}
        </Button>
      </ModalFooter>
    </ValidatedForm>
  );
};

export default PurchaseOrderApprovalModal;
