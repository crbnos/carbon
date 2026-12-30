// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { ValidatedForm } from "@carbon/form";
import {
  Button,
  Copy,
  Input,
  InputGroup,
  InputRightElement,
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
import { useState } from "react";
import type { FetcherWithComponents } from "react-router";
import { Recipients, SupplierContact, TextArea } from "~/components/Form";
import { useIntegrations } from "~/hooks/useIntegrations";
import { supplierQuoteFinalizeValidator } from "~/modules/purchasing/purchasing.models";
import { DEFAULT_SUPPLIER_QUOTE_MESSAGE } from "~/modules/purchasing/supplierQuoteEmailDefaults";
import type {
  SupplierQuote,
  SupplierQuoteLine
} from "~/modules/purchasing/types";
import { path } from "~/utils/path";
import SupplierFilesPicker from "./SupplierFilesPicker";

type SupplierQuoteSendModalProps = {
  open?: boolean;
  onClose: () => void;
  quote?: SupplierQuote;
  lines: SupplierQuoteLine[];
  fetcher: FetcherWithComponents<{}>;
  externalLinkId?: string;
  defaultCc?: string[];
};

const SupplierQuoteSendModal = ({
  open = true,
  onClose,
  ...props
}: SupplierQuoteSendModalProps) => (
  <Modal
    open={open}
    onOpenChange={(open) => {
      if (!open) {
        onClose();
      }
    }}
  >
    <ModalContent>
      <SupplierQuoteSendBody onClose={onClose} {...props} />
    </ModalContent>
  </Modal>
);

const SupplierQuoteSendBody = ({
  quote,
  lines,
  onClose,
  fetcher,
  externalLinkId,
  defaultCc = []
}: Omit<SupplierQuoteSendModalProps, "open">) => {
  const { t } = useLingui();
  const integrations = useIntegrations();
  const canEmail = integrations.has("email");

  const [notificationType, setNotificationType] = useState(
    canEmail ? "Email" : "Share"
  );
  const [contactMissingEmail, setContactMissingEmail] = useState(false);
  const [filesLoading, setFilesLoading] = useState(false);
  const digitalQuoteUrl =
    externalLinkId && typeof window !== "undefined"
      ? `${window.location.origin}${path.to.externalSupplierQuote(
          externalLinkId
        )}`
      : "";

  if (!canEmail) {
    return (
      <>
        <ModalHeader>
          <ModalTitle>Send {quote?.supplierQuoteId}</ModalTitle>
          <ModalDescription>
            Copy this link to share the quote with a supplier
          </ModalDescription>
        </ModalHeader>
        <ModalBody>
          <InputGroup>
            <Input
              aria-label={t`Share link`}
              value={digitalQuoteUrl}
              isReadOnly
            />
            <InputRightElement>
              <Copy text={digitalQuoteUrl} />
            </InputRightElement>
          </InputGroup>
        </ModalBody>
        <ModalFooter>
          <Button variant="secondary" onClick={onClose}>
            <Trans>Close</Trans>
          </Button>
        </ModalFooter>
      </>
    );
  }

  return (
    <ValidatedForm
      method="post"
      validator={supplierQuoteFinalizeValidator}
      action={path.to.supplierQuoteSend(quote?.id || "")}
      onSubmit={onClose}
      defaultValues={{
        notification: notificationType as "Email" | "Share",
        supplierContact: quote?.supplierContactId ?? undefined,
        message: DEFAULT_SUPPLIER_QUOTE_MESSAGE,
        cc: defaultCc
      }}
      fetcher={fetcher}
    >
      <ModalHeader>
        <ModalTitle>Send {quote?.supplierQuoteId}</ModalTitle>
        <ModalDescription>
          Share the supplier quote via link or email.
        </ModalDescription>
      </ModalHeader>
      <ModalBody>
        <VStack spacing={4}>
          {/* Share always; Email where it's set up. */}
          <Recipients.Send
            aria-label={t`Send the supplier quote`}
            value={notificationType}
            onChange={setNotificationType}
            options={[
              { value: "Share", label: t`Share link` },
              ...(canEmail ? [{ value: "Email", label: t`Email` }] : [])
            ]}
            hasDefaultCc={defaultCc.length > 0}
            search={{ type: "employee" }}
            note={
              notificationType === "Share" ? (
                <InputGroup>
                  <Input
                    id="digitalQuoteUrl"
                    aria-label={t`Share link`}
                    value={digitalQuoteUrl}
                    isReadOnly
                  />
                  <InputRightElement>
                    <Copy text={digitalQuoteUrl} />
                  </InputRightElement>
                </InputGroup>
              ) : undefined
            }
            to={
              <SupplierContact
                name="supplierContact"
                label=""
                aria-label={t`To`}
                supplier={quote?.supplierId ?? undefined}
                warnIfNoEmail={notificationType === "Email"}
                onMissingEmailChange={setContactMissingEmail}
              />
            }
          />
          <div className="w-full" hidden={notificationType !== "Email"}>
            <TextArea name="message" label={t`Email message`} rows={4} />
          </div>
          {notificationType === "Email" && (
            <SupplierFilesPicker
              lines={lines}
              onLoadingChange={setFilesLoading}
            />
          )}
        </VStack>
      </ModalBody>
      <ModalFooter>
        {notificationType === "Share" ? (
          <Button variant="secondary" onClick={onClose}>
            <Trans>Close</Trans>
          </Button>
        ) : (
          <>
            <Button variant="secondary" onClick={onClose}>
              <Trans>Cancel</Trans>
            </Button>
            <Button
              type="submit"
              isDisabled={
                notificationType === "Email" &&
                (contactMissingEmail || filesLoading)
              }
            >
              <Trans>Send</Trans>
            </Button>
          </>
        )}
      </ModalFooter>
    </ValidatedForm>
  );
};

export default SupplierQuoteSendModal;
