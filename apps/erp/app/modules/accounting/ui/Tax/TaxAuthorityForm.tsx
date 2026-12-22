// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import { ValidatedForm } from "@carbon/form";
import { toastServiceError, useAction } from "@carbon/query";
import {
  HStack,
  ModalDrawer,
  ModalDrawerBody,
  ModalDrawerContent,
  ModalDrawerFooter,
  ModalDrawerHeader,
  ModalDrawerProvider,
  ModalDrawerTitle,
  toast,
  VStack
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import type { PostgrestSingleResponse } from "@supabase/supabase-js";
import type { z } from "zod";
import {
  CustomFormFields,
  Hidden,
  Input,
  Submit,
  Supplier
} from "~/components/Form";
import { usePermissions } from "~/hooks";
import { taxAuthorityValidator } from "~/modules/accounting/accounting.models";
import { path } from "~/utils/path";

type TaxAuthorityFormProps = {
  initialValues: z.infer<typeof taxAuthorityValidator>;
  type?: "modal" | "drawer";
  open?: boolean;
  onClose: (data?: { id: string; name: string }) => void;
  /** Called with the new authority's id once the modal form has created it. */
  onCreated?: (id: string) => void;
};

const TaxAuthorityForm = ({
  initialValues,
  open = true,
  type = "drawer",
  onClose,
  onCreated
}: TaxAuthorityFormProps) => {
  const { t } = useLingui();
  const permissions = usePermissions();
  // Only a modal reacts here: the page form's route handles its own result.
  const fetcher = useAction<PostgrestSingleResponse<{ id: string }>>({
    onSuccess: (data) => {
      if (type !== "modal") return;
      if (data.data) onCreated?.(data.data.id);
      onClose?.();
      toast.success(t`Created tax authority`);
    },
    onError: (data) => {
      if (type !== "modal") return;
      toastServiceError(data);
    }
  });

  const isEditing = initialValues.id !== undefined;
  const isDisabled = isEditing
    ? !permissions.has(Permissions.Accounting.TaxAuthorities.Edit)
    : !permissions.has(Permissions.Accounting.TaxAuthorities.Create);

  return (
    <ModalDrawerProvider type={type}>
      <ModalDrawer
        open={open}
        onOpenChange={(open) => {
          if (!open) onClose?.();
        }}
      >
        <ModalDrawerContent>
          <ValidatedForm
            validator={taxAuthorityValidator}
            method="post"
            action={
              isEditing
                ? path.to.taxAuthority(initialValues.id!)
                : path.to.newTaxAuthority
            }
            defaultValues={initialValues}
            fetcher={fetcher}
            className="flex flex-col h-full"
          >
            <ModalDrawerHeader>
              <ModalDrawerTitle>
                {isEditing ? (
                  <Trans>Edit Tax Authority</Trans>
                ) : (
                  <Trans>New Tax Authority</Trans>
                )}
              </ModalDrawerTitle>
            </ModalDrawerHeader>
            <ModalDrawerBody>
              <Hidden name="id" />
              <Hidden name="type" value={type} />
              <VStack spacing={4}>
                <Input name="name" label={t`Name`} />
                <Supplier
                  name="supplierId"
                  label={t`Supplier`}
                  helperText={t`The supplier you pay this authority's tax to`}
                />
                <CustomFormFields table="taxAuthority" />
              </VStack>
            </ModalDrawerBody>
            <ModalDrawerFooter>
              <HStack>
                <Submit isDisabled={isDisabled}>
                  <Trans>Save</Trans>
                </Submit>
              </HStack>
            </ModalDrawerFooter>
          </ValidatedForm>
        </ModalDrawerContent>
      </ModalDrawer>
    </ModalDrawerProvider>
  );
};

export default TaxAuthorityForm;
