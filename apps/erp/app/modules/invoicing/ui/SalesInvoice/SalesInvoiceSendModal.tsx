// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { ValidatedForm } from "@carbon/form";
import { useAction } from "@carbon/query";
import {
  Button,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalOverlay,
  ModalTitle,
  toast,
  VStack
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { CustomerContact, EmailRecipients, Submit } from "~/components/Form";
import { salesInvoiceSendValidator } from "~/modules/invoicing/invoicing.models";
import type { action } from "~/routes/x+/sales-invoice+/$invoiceId.send";
import { path } from "~/utils/path";

type SalesInvoiceSendModalProps = {
  open: boolean;
  onClose: () => void;
  invoiceId: string;
  customerId: string | null;
  customerContactId: string | null;
  defaultCc: string[];
};

/** Emails a posted invoice to the contact and CC the person picks. */
export default function SalesInvoiceSendModal({
  open,
  onClose,
  ...props
}: SalesInvoiceSendModalProps) {
  return (
    <Modal open={open} onOpenChange={(open) => !open && onClose()}>
      <ModalOverlay />
      <ModalContent>
        <SalesInvoiceSendForm {...props} onClose={onClose} />
      </ModalContent>
    </Modal>
  );
}

function SalesInvoiceSendForm({
  onClose,
  invoiceId,
  customerId,
  customerContactId,
  defaultCc
}: Omit<SalesInvoiceSendModalProps, "open">) {
  const { t } = useLingui();
  const [contactMissingEmail, setContactMissingEmail] = useState(false);
  const fetcher = useAction<typeof action>({
    onSuccess: () => {
      toast.success(t`Sending invoice`);
      onClose();
    }
  });

  return (
    <ValidatedForm
      validator={salesInvoiceSendValidator}
      method="post"
      action={path.to.salesInvoiceSend(invoiceId)}
      fetcher={fetcher}
      defaultValues={{
        customerContact: customerContactId ?? undefined,
        cc: defaultCc
      }}
    >
      <ModalHeader>
        <ModalTitle>
          <Trans>Send invoice</Trans>
        </ModalTitle>
      </ModalHeader>
      <ModalBody>
        <VStack spacing={4}>
          <CustomerContact
            name="customerContact"
            customer={customerId ?? undefined}
            warnIfNoEmail
            onMissingEmailChange={setContactMissingEmail}
          />
          <EmailRecipients
            name="cc"
            label={t`CC`}
            type="employee"
            customerId={customerId ?? undefined}
          />
        </VStack>
      </ModalBody>
      <ModalFooter>
        <Button variant="secondary" onClick={onClose}>
          <Trans>Cancel</Trans>
        </Button>
        <Submit
          withBlocker={false}
          isDisabled={fetcher.state !== "idle" || contactMissingEmail}
        >
          <Trans>Send</Trans>
        </Submit>
      </ModalFooter>
    </ValidatedForm>
  );
}
