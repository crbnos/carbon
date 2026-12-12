// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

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
import { purchaseInvoicePostingDateValidator } from "~/modules/invoicing/invoicing.models";
import type { action } from "~/routes/x+/purchase-invoice+/$invoiceId.posting-date";
import { path } from "~/utils/path";

type Props = {
  invoiceId: string;
  /** The date offered: the day the supplier issued the invoice, else the day
   *  it is posted on. */
  defaultDate: string;
  open: boolean;
  onClose: () => void;
};

/** Moves a posted invoice to another posting date. The server decides
 *  whether the date and the invoice allow it, and says why when they do not. */
export default function PurchaseInvoicePostingDateModal({
  invoiceId,
  defaultDate,
  open,
  onClose
}: Props) {
  const { t } = useLingui();
  const fetcher = useAction<typeof action>({
    onSuccess: () => {
      toast.success(t`Posting date changed`);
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
      <ModalContent
        data-testid={getTestId("dialog", "purchaseInvoice.postingDate")}
      >
        <ValidatedForm
          method="post"
          action={path.to.purchaseInvoicePostingDate(invoiceId)}
          validator={purchaseInvoicePostingDateValidator}
          defaultValues={{ postingDate: defaultDate }}
          fetcher={fetcher}
        >
          <ModalHeader>
            <ModalTitle>
              <Trans>Change Posting Date</Trans>
            </ModalTitle>
            <ModalDescription>
              <Trans>
                Carbon takes the invoice off the day it is posted on and books
                it on the new day. The invoice keeps its number, payments and
                due date. Both accounting periods must be open.
              </Trans>
            </ModalDescription>
          </ModalHeader>
          <ModalBody>
            <DatePicker name="postingDate" label={t`Posting Date`} />
          </ModalBody>
          <ModalFooter>
            <HStack>
              <Button type="button" variant="secondary" onClick={onClose}>
                <Trans>Cancel</Trans>
              </Button>
              <Submit withBlocker={false}>
                <Trans>Change Date</Trans>
              </Submit>
            </HStack>
          </ModalFooter>
        </ValidatedForm>
      </ModalContent>
    </Modal>
  );
}
