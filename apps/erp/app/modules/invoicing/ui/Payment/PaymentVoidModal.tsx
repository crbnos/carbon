// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import { ValidatedForm } from "@carbon/form";
import { useAction } from "@carbon/query";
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
  toast
} from "@carbon/react";
import { getTestId } from "@carbon/testing";
import { Trans, useLingui } from "@lingui/react/macro";
import { DatePicker, Submit } from "~/components/Form";
import { useCompanyToday, usePermissions } from "~/hooks";
import { paymentVoidValidator } from "~/modules/invoicing/invoicing.models";
import type { action } from "~/routes/x+/payments+/$paymentId.void";
import { path } from "~/utils/path";

type Props = {
  paymentId: string;
  /** The payment's number, as its page names it. */
  readableId: string;
  open: boolean;
  onClose: () => void;
};

/** Voids a posted payment, on today or a past date. The server decides
 *  whether the date and the payment allow it, and says why when they do not. */
export default function PaymentVoidModal({
  paymentId,
  readableId,
  open,
  onClose
}: Props) {
  const { t } = useLingui();
  const today = useCompanyToday();
  // A past date needs Edit on Journal Entries; without it the void posts today.
  const canBackdate = usePermissions().has(
    Permissions.Accounting.JournalEntries.Edit
  );
  const fetcher = useAction<typeof action>({
    onSuccess: () => {
      toast.success(t`Payment voided`);
      onClose();
    }
  });

  return (
    <Modal
      open={open}
      onOpenChange={(isOpen) => {
        if (!isOpen) onClose();
      }}
    >
      <ModalContent data-testid={getTestId("dialog", "payment.void")}>
        <ValidatedForm
          method="post"
          action={path.to.paymentVoid(paymentId)}
          validator={paymentVoidValidator}
          defaultValues={{ postingDate: today }}
          fetcher={fetcher}
        >
          <ModalHeader>
            <ModalTitle>
              <Trans>Void {readableId}</Trans>
            </ModalTitle>
            <ModalDescription>
              <Trans>
                Are you sure you want to void this payment? This will reverse
                its accounting entries and applications. This cannot be undone.
              </Trans>
            </ModalDescription>
          </ModalHeader>
          {canBackdate && (
            <ModalBody>
              <DatePicker name="postingDate" label={t`Posting Date`} />
            </ModalBody>
          )}
          <ModalFooter>
            <HStack>
              <Button type="button" variant="secondary" onClick={onClose}>
                <Trans>Cancel</Trans>
              </Button>
              <Submit variant="destructive" withBlocker={false}>
                <Trans>Void</Trans>
              </Submit>
            </HStack>
          </ModalFooter>
        </ValidatedForm>
      </ModalContent>
    </Modal>
  );
}
