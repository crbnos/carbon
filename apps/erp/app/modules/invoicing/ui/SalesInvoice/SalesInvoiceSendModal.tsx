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
  toast
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { CustomerContact, Recipients, Submit } from "~/components/Form";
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
  defaultBcc: string[];
};

/** Emails a posted invoice to the contact, CC and BCC the person picks. */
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
  defaultCc,
  defaultBcc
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
        cc: defaultCc,
        bcc: defaultBcc
      }}
    >
      <ModalHeader>
        <ModalTitle>
          <Trans>Send invoice</Trans>
        </ModalTitle>
      </ModalHeader>
      <ModalBody>
        {/* Post Invoice's recipients box, without its Send row: this sends
            by email. CC and BCC start open when they have a default, since a
            collapsed row posts none of its addresses. */}
        <Recipients.Root
          defaultShown={[
            ...(defaultCc.length > 0 ? ["cc"] : []),
            ...(defaultBcc.length > 0 ? ["bcc"] : [])
          ]}
        >
          <Recipients.Row
            label={t`To`}
            end={
              <>
                <Recipients.Reveal row="cc">{t`CC`}</Recipients.Reveal>
                <Recipients.Reveal row="bcc">{t`BCC`}</Recipients.Reveal>
              </>
            }
          >
            <CustomerContact
              name="customerContact"
              label=""
              aria-label={t`To`}
              customer={customerId ?? undefined}
              warnIfNoEmail
              onMissingEmailChange={setContactMissingEmail}
            />
          </Recipients.Row>
          <Recipients.Row id="cc" label={t`CC`} htmlFor="cc" collapsed>
            <Recipients.Input name="cc" customerId={customerId ?? undefined} />
          </Recipients.Row>
          <Recipients.Row id="bcc" label={t`BCC`} htmlFor="bcc" collapsed>
            <Recipients.Input
              name="bcc"
              placeholder={t`Hidden from the other recipients`}
              customerId={customerId ?? undefined}
            />
          </Recipients.Row>
        </Recipients.Root>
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
