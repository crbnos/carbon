// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import { ValidatedForm } from "@carbon/form";
import { useAction } from "@carbon/query";
import {
  Button,
  Drawer,
  DrawerBody,
  DrawerContent,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
  HStack,
  toast,
  toastError,
  VStack
} from "@carbon/react";
import { getTestId } from "@carbon/testing";
import { Trans, useLingui } from "@lingui/react/macro";
import type { PostgrestResponse } from "@supabase/supabase-js";
import type { z } from "zod";
import {
  CustomFormFields,
  Hidden,
  Input,
  PhoneInput,
  Submit,
  SupplierLocation,
  TextArea
} from "~/components/Form";
import { usePermissions } from "~/hooks";
import {
  supplierContactEmailRequiredValidator,
  supplierContactValidator
} from "~/modules/purchasing/purchasing.models";
import { path } from "~/utils/path";

type SupplierContactFormProps = {
  supplierId: string;
  initialValues: z.infer<typeof supplierContactValidator>;
  type?: "modal" | "drawer";
  open?: boolean;
  onClose: () => void;
  /** Company settings require an email on these contacts. */
  requireEmail?: boolean;
};

const SupplierContactForm = ({
  supplierId,
  initialValues,
  open = true,
  type = "drawer",
  onClose,
  requireEmail = false
}: SupplierContactFormProps) => {
  const { t } = useLingui();
  // Only a modal reacts here: the page form's route handles its own result.
  // A modal closed by hand mid-save already ran onClose: skip it and the toast.
  const fetcher = useAction<PostgrestResponse<{ id: string }>>({
    onSuccess: () => {
      if (type !== "modal" || !open) return;
      onClose?.();
      toast.success(`Created supplier contact`);
    },
    onError: () => {
      if (type !== "modal" || !open) return;
      toastError(t`Failed to create supplier contact`);
    }
  });

  const permissions = usePermissions();
  const isEditing = !!initialValues?.id;
  const isDisabled = isEditing
    ? !permissions.has(Permissions.Purchasing.Suppliers.Edit)
    : !permissions.has(Permissions.Purchasing.Suppliers.Create);

  return (
    <Drawer
      open={open}
      onOpenChange={(open) => {
        if (!open) onClose?.();
      }}
    >
      <DrawerContent>
        <ValidatedForm
          data-testid={getTestId("form", "supplier.contact")}
          validator={
            requireEmail
              ? supplierContactEmailRequiredValidator
              : supplierContactValidator
          }
          method="post"
          action={
            isEditing
              ? path.to.supplierContact(supplierId, initialValues.id!)
              : path.to.newSupplierContact(supplierId)
          }
          defaultValues={initialValues}
          fetcher={fetcher}
          className="flex flex-col h-full"
        >
          <DrawerHeader>
            <DrawerTitle>{isEditing ? "Edit" : "New"} Contact</DrawerTitle>
          </DrawerHeader>
          <DrawerBody>
            <Hidden name="id" />
            <Hidden name="type" value={type} />
            <Hidden name="contactId" />
            <VStack spacing={4}>
              <Input name="email" label={t`Email`} isOptional={!requireEmail} />
              <Input name="firstName" label={t`First Name`} />
              <Input name="lastName" label={t`Last Name`} />
              <Input name="title" label={t`Title`} />
              <PhoneInput name="mobilePhone" label={t`Mobile Phone`} />
              <PhoneInput name="homePhone" label={t`Home Phone`} />
              <PhoneInput name="workPhone" label={t`Work Phone`} />
              <PhoneInput name="fax" label={t`Fax`} />
              <SupplierLocation
                name="supplierLocationId"
                label={t`Location`}
                supplier={supplierId}
              />
              <TextArea name="notes" label={t`Notes`} />
              <CustomFormFields table="supplierContact" />
            </VStack>
          </DrawerBody>
          <DrawerFooter>
            <HStack>
              <Submit isDisabled={isDisabled}>
                <Trans>Save</Trans>
              </Submit>
              <Button size="md" variant="solid" onClick={onClose}>
                <Trans>Cancel</Trans>
              </Button>
            </HStack>
          </DrawerFooter>
        </ValidatedForm>
      </DrawerContent>
    </Drawer>
  );
};

export default SupplierContactForm;
