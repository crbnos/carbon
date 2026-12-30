// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { ValidatedForm } from "@carbon/form";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Heading,
  HStack,
  Modal,
  ModalBody,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  VStack
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { useEffect, useState } from "react";
import { LuMailX } from "react-icons/lu";
import { useFetcher } from "react-router";
import { SupplierContact, TextArea } from "~/components/Form";
import { useIntegrations } from "~/hooks/useIntegrations";
import { purchasingRfqFinalizeValidator } from "~/modules/purchasing/purchasing.models";
import { DEFAULT_SUPPLIER_QUOTE_MESSAGE } from "~/modules/purchasing/supplierQuoteEmailDefaults";
import type { PurchasingRFQLine } from "~/modules/purchasing/types";
import SupplierFilesPicker from "~/modules/purchasing/ui/SupplierQuote/SupplierFilesPicker";
import { path } from "~/utils/path";

type FinalizeRFQModalProps = {
  rfqId: string;
  lines: PurchasingRFQLine[];
  suppliers: {
    id: string;
    supplierId: string;
    supplier: { id: string; name: string };
  }[];
  open?: boolean;
  onClose: () => void;
};

const FinalizeRFQModal = ({
  open = true,
  onClose,
  ...props
}: FinalizeRFQModalProps) => (
  <Modal
    open={open}
    onOpenChange={(open) => {
      if (!open) {
        onClose();
      }
    }}
  >
    <ModalContent>
      <FinalizeRFQBody onClose={onClose} {...props} />
    </ModalContent>
  </Modal>
);

const FinalizeRFQBody = ({
  rfqId,
  lines,
  suppliers,
  onClose
}: Omit<FinalizeRFQModalProps, "open">) => {
  const { t } = useLingui();
  const integrations = useIntegrations();
  const canEmail = integrations.has("email");
  const fetcher = useFetcher<{ error: string | null }>();
  const isLoading = fetcher.state !== "idle";
  const [filesLoading, setFilesLoading] = useState(() =>
    lines.some((line) => line.itemId)
  );

  useEffect(() => {
    if (fetcher.state === "loading") {
      onClose();
    }
  }, [fetcher.state, onClose]);

  // Build default values with all suppliers
  const defaultValues = {
    message: DEFAULT_SUPPLIER_QUOTE_MESSAGE,
    suppliers: suppliers.map((s) => ({
      supplierId: s.supplierId,
      rfqSupplierId: s.id,
      contactId: ""
    }))
  };

  return (
    <ValidatedForm
      method="post"
      validator={purchasingRfqFinalizeValidator}
      action={path.to.purchasingRfqFinalize(rfqId)}
      onSubmit={onClose}
      defaultValues={defaultValues}
      fetcher={fetcher}
    >
      <ModalHeader>
        <ModalTitle>
          <Trans>Send RFQ to Suppliers</Trans>
        </ModalTitle>
        <ModalDescription>
          Create supplier quotes and send quote requests to the selected
          suppliers.
        </ModalDescription>
      </ModalHeader>

      <ModalBody>
        <VStack spacing={4}>
          {!canEmail ? (
            <Alert variant="warning">
              <LuMailX className="h-4 w-4" />
              <AlertTitle>
                <Trans>Email notifications not configured</Trans>
              </AlertTitle>
              <AlertDescription>
                Configure the Resend integration to enable email notifications.
                Supplier quotes will still be created and you can share links
                manually.
              </AlertDescription>
            </Alert>
          ) : null}
          <VStack spacing={4} className="w-full">
            {suppliers.map((supplier, index) => (
              <VStack
                key={supplier.id}
                spacing={2}
                className="w-full p-4 border rounded-lg"
              >
                <HStack className="w-full justify-between">
                  <Heading size="h4" as="h3">
                    {supplier.supplier.name}
                  </Heading>
                </HStack>

                <input
                  type="hidden"
                  name={`suppliers[${index}].supplierId`}
                  value={supplier.supplierId}
                />
                <input
                  type="hidden"
                  name={`suppliers[${index}].rfqSupplierId`}
                  value={supplier.id}
                />

                {canEmail && (
                  <SupplierContact
                    name={`suppliers[${index}].contactId`}
                    supplier={supplier.supplierId}
                    label={t`Contact (optional)`}
                    warnIfNoEmail
                  />
                )}
              </VStack>
            ))}
          </VStack>

          {canEmail && (
            <div className="w-full space-y-1">
              <TextArea
                name="message"
                label={t`Email message for all suppliers`}
                rows={4}
              />
              <p className="text-sm text-muted-foreground">
                <Trans>
                  RFQ notes stay private. Include any supplier instructions in
                  the email message above.
                </Trans>
              </p>
            </div>
          )}

          <SupplierFilesPicker
            lines={lines}
            onLoadingChange={setFilesLoading}
          />

          <div className="text-sm text-muted-foreground">
            {lines.length} line item{lines.length !== 1 ? "s" : ""} will be
            included in each supplier quote.
          </div>
        </VStack>
      </ModalBody>

      <ModalFooter>
        <Button variant="secondary" onClick={onClose}>
          <Trans>Cancel</Trans>
        </Button>
        <Button
          type="submit"
          isDisabled={isLoading || filesLoading}
          isLoading={isLoading}
        >
          Send to {suppliers.length} Supplier
          {suppliers.length !== 1 ? "s" : ""}
        </Button>
      </ModalFooter>
    </ValidatedForm>
  );
};

export default FinalizeRFQModal;
