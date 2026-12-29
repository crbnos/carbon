// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import { ValidatedForm } from "@carbon/form";
import { useAction } from "@carbon/query";
import {
  Button,
  HStack,
  ModalDrawer,
  ModalDrawerBody,
  ModalDrawerContent,
  ModalDrawerFooter,
  ModalDrawerHeader,
  ModalDrawerProvider,
  ModalDrawerTitle,
  toast,
  toastError,
  VStack
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import type { PostgrestResponse } from "@supabase/supabase-js";
import type { z } from "zod";
import { CustomFormFields, Hidden, Input, Submit } from "~/components/Form";
import BadgeColor from "~/components/Form/BadgeColor";
import { usePermissions } from "~/hooks";
import { customerStatusValidator } from "~/modules/sales/sales.models";
import { path } from "~/utils/path";

type CustomerStatusFormProps = {
  initialValues: z.infer<typeof customerStatusValidator>;
  type?: "modal" | "drawer";
  open?: boolean;
  onClose: () => void;
};

const CustomerStatusForm = ({
  initialValues,
  open = true,
  type = "drawer",
  onClose
}: CustomerStatusFormProps) => {
  const { t } = useLingui();
  const permissions = usePermissions();

  // Only a modal reacts here: the page form's route handles its own result.
  // A modal closed by hand mid-save already ran onClose: skip it and the toast.
  const fetcher = useAction<PostgrestResponse<{ id: string }>>({
    onSuccess: () => {
      if (type !== "modal" || !open) return;
      onClose?.();
      toast.success(t`Created customer status`);
    },
    onError: (data) => {
      if (type !== "modal" || !open) return;
      toastError(t`Failed to create customer status`, data.error);
    }
  });

  const isEditing = initialValues.id !== undefined;
  const isDisabled = isEditing
    ? !permissions.has(Permissions.Sales.Statuses.Edit)
    : !permissions.has(Permissions.Sales.Statuses.Create);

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
            validator={customerStatusValidator}
            method="post"
            action={
              isEditing
                ? path.to.customerStatus(initialValues.id!)
                : path.to.newCustomerStatus
            }
            defaultValues={initialValues}
            fetcher={fetcher}
            className="flex flex-col h-full"
          >
            <ModalDrawerHeader>
              <ModalDrawerTitle>
                {isEditing ? <Trans>Edit</Trans> : <Trans>New</Trans>}{" "}
                <Trans>Customer Status</Trans>
              </ModalDrawerTitle>
            </ModalDrawerHeader>
            <ModalDrawerBody>
              <Hidden name="id" />
              <Hidden name="type" value={type} />
              <VStack spacing={4}>
                <Input name="name" label={t`Customer Status`} />
                <BadgeColor />
                <CustomFormFields table="customerStatus" />
              </VStack>
            </ModalDrawerBody>
            <ModalDrawerFooter>
              <HStack>
                <Submit hideShortcutKey isDisabled={isDisabled}>
                  <Trans>Save</Trans>
                </Submit>
                <Button size="md" variant="solid" onClick={() => onClose()}>
                  <Trans>Cancel</Trans>
                </Button>
              </HStack>
            </ModalDrawerFooter>
          </ValidatedForm>
        </ModalDrawerContent>
      </ModalDrawer>
    </ModalDrawerProvider>
  );
};

export default CustomerStatusForm;
