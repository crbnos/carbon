// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  type CredentialField,
  type CredentialForm,
  credentialFieldName,
  credentialSchema
} from "@carbon/ee/integrations/credential-fields";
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
  toast,
  VStack
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMemo } from "react";
import {
  Boolean as BooleanField,
  Hidden,
  Input,
  MultiSelect,
  Number as NumberField,
  Password,
  Select,
  Submit,
  TextArea
} from "~/components/Form";
import { getIntegrationError } from "~/modules/settings/integration-errors";
import { path } from "~/utils/path";

/** Which account the form is for: a new one by name, or Reconnect of one row. */
export type CredentialTarget =
  | { name: string }
  | { connectionId: string; name: string };

type SaveResult =
  | { data: { saved: true; id: string }; error: null }
  | { data: { saved: false; code: string }; error: null }
  | { data: null; error: { message: string } };

/**
 * The form a pasted (non-OAuth) workflow connection is entered through — an API
 * key, a username and password, or a piece's custom form — in place of the
 * consent popup. Its fields come from the server (`credentialForm`), built from
 * the piece's own declaration. A Reconnect asks for every field again: nothing
 * stored is ever sent back to the browser.
 */
export function CredentialModal({
  open,
  pieceName,
  appLabel,
  form,
  target,
  onClose
}: {
  open: boolean;
  pieceName: string;
  appLabel: string;
  form: CredentialForm;
  target: CredentialTarget;
  onClose: () => void;
}) {
  const { t, i18n } = useLingui();
  const schema = useMemo(() => credentialSchema(form), [form]);
  const reconnect = "connectionId" in target;

  const fetcher = useAction<SaveResult>({
    onSuccess: (result) => {
      const data = "data" in result ? result.data : null;
      if (data === null) return;
      if (data.saved) {
        toast.success(reconnect ? t`Reconnected` : t`Account connected`);
        onClose();
        return;
      }
      const failure = getIntegrationError("connection", data.code);
      if (failure) {
        toast.error(i18n._(failure.title), {
          description: i18n._(failure.description)
        });
      } else {
        toast.error(t`Couldn't save the connection.`);
      }
    }
  });

  return (
    <Modal
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <ModalContent>
        <ValidatedForm
          // A new form for each account, so a Reconnect never shows what was
          // typed for another one.
          key={"connectionId" in target ? target.connectionId : target.name}
          method="post"
          action={path.to.api.integrationCredential(pieceName)}
          validator={schema}
          fetcher={fetcher}
          className="flex flex-col h-full"
        >
          {reconnect ? (
            <Hidden name="connectionId" value={target.connectionId} />
          ) : (
            <Hidden name="name" value={target.name} />
          )}
          <ModalHeader>
            <ModalTitle>
              {reconnect ? (
                <Trans>Reconnect {target.name}</Trans>
              ) : (
                <Trans>Connect {appLabel}</Trans>
              )}
            </ModalTitle>
            <ModalDescription>
              <Trans>
                {appLabel} checks these details before Carbon saves them. Carbon
                keeps them encrypted and never shows them again.
              </Trans>
            </ModalDescription>
          </ModalHeader>
          <ModalBody>
            <VStack spacing={4}>
              {form.fields.map((field) => (
                <CredentialInput key={field.key} field={field} />
              ))}
            </VStack>
          </ModalBody>
          <ModalFooter>
            <HStack>
              <Button size="md" variant="solid" onClick={onClose}>
                <Trans>Cancel</Trans>
              </Button>
              <Submit>
                {reconnect ? <Trans>Reconnect</Trans> : <Trans>Connect</Trans>}
              </Submit>
            </HStack>
          </ModalFooter>
        </ValidatedForm>
      </ModalContent>
    </Modal>
  );
}

/** One field of the form. Labels and help are the piece's own words. */
function CredentialInput({ field }: { field: CredentialField }) {
  if (field.kind === "help") {
    return <p className="text-sm text-muted-foreground">{field.text}</p>;
  }
  const name = credentialFieldName(field.key);
  const common = {
    name,
    label: field.label,
    helperText: field.description
  };
  switch (field.kind) {
    case "secret":
      return (
        <Password
          name={name}
          label={field.label}
          isRequired={field.required}
          autoComplete="new-password"
        />
      );
    case "textarea":
      return <TextArea {...common} />;
    case "number":
      return <NumberField {...common} />;
    case "checkbox":
      return (
        <BooleanField
          name={name}
          label={field.label}
          description={field.description}
        />
      );
    case "select":
      return (
        <Select
          {...common}
          isOptional={!field.required}
          options={field.options ?? []}
        />
      );
    case "multiselect":
      return <MultiSelect {...common} options={field.options ?? []} />;
    default:
      return <Input {...common} autoComplete="off" />;
  }
}
