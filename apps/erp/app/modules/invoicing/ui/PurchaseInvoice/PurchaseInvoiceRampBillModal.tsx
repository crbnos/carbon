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
import { Trans, useLingui } from "@lingui/react/macro";
import { Input, Submit } from "~/components/Form";
import { purchaseInvoiceRampBillValidator } from "~/modules/invoicing/invoicing.models";
import type { action as linkAction } from "~/routes/x+/purchase-invoice+/$invoiceId.ramp-bill";
import type { action as unlinkAction } from "~/routes/x+/purchase-invoice+/$invoiceId.ramp-bill-unlink";
import { path } from "~/utils/path";

type Props = { invoiceId: string; open: boolean; onClose: () => void };

/** Names the Ramp bill a posted invoice is, for an invoice entered in Carbon
 *  whose bill is also in Ramp. The server checks the pair; the next Ramp sync
 *  checks the bill against the invoice and confirms it. */
export default function PurchaseInvoiceRampBillModal({
  invoiceId,
  open,
  onClose
}: Props) {
  const { t } = useLingui();
  const fetcher = useAction<typeof linkAction>({
    onSuccess: () => {
      toast.success(t`Linked to Ramp bill`);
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
      <ModalContent>
        <ValidatedForm
          method="post"
          action={path.to.purchaseInvoiceRampBill(invoiceId)}
          validator={purchaseInvoiceRampBillValidator}
          defaultValues={{ rampBill: "" }}
          fetcher={fetcher}
        >
          <ModalHeader>
            <ModalTitle>
              <Trans>Link to Ramp bill</Trans>
            </ModalTitle>
            <ModalDescription>
              <Trans>
                Use this when the invoice was entered in Carbon and the same
                bill is in Ramp. At the next sync Carbon checks the bill against
                this invoice and marks it synced in Ramp without posting
                anything. Ramp's payment then pays this invoice.
              </Trans>
            </ModalDescription>
          </ModalHeader>
          <ModalBody>
            <Input
              name="rampBill"
              label={t`Ramp bill link or ID`}
              helperText={t`In Ramp, open the bill and copy the link from the browser's address bar.`}
              autoFocus
            />
          </ModalBody>
          <ModalFooter>
            <HStack>
              <Button type="button" variant="secondary" onClick={onClose}>
                <Trans>Cancel</Trans>
              </Button>
              <Submit withBlocker={false}>
                <Trans>Link</Trans>
              </Submit>
            </HStack>
          </ModalFooter>
        </ValidatedForm>
      </ModalContent>
    </Modal>
  );
}

/** Removes a link made by hand, while the Ramp sync has not accepted it. */
export function PurchaseInvoiceRampBillUnlinkModal({
  invoiceId,
  open,
  onClose
}: Props) {
  const { t } = useLingui();
  const fetcher = useAction<typeof unlinkAction>({
    onSuccess: () => {
      toast.success(t`Unlinked from Ramp bill`);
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
      <ModalContent>
        <ModalHeader>
          <ModalTitle>
            <Trans>Unlink from Ramp bill</Trans>
          </ModalTitle>
          <ModalDescription>
            <Trans>
              The Ramp sync has not accepted this link yet. Unlink it if it
              names the wrong bill, then link the right one.
            </Trans>
          </ModalDescription>
        </ModalHeader>
        <ModalFooter>
          <HStack>
            <Button type="button" variant="secondary" onClick={onClose}>
              <Trans>Cancel</Trans>
            </Button>
            <fetcher.Form
              method="post"
              action={path.to.purchaseInvoiceRampBillUnlink(invoiceId)}
            >
              <Button
                type="submit"
                variant="destructive"
                isLoading={fetcher.state !== "idle"}
                isDisabled={fetcher.state !== "idle"}
              >
                <Trans>Unlink</Trans>
              </Button>
            </fetcher.Form>
          </HStack>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
