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
  VStack
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import type { PostgrestResponse } from "@supabase/supabase-js";
import { useState } from "react";
import type { z } from "zod";
import {
  CustomFormFields,
  Hidden,
  Input,
  InputControlled,
  Submit
} from "~/components/Form";
import { usePermissions } from "~/hooks";
import { materialSubstanceValidator } from "~/modules/items/items.models";
import { path } from "~/utils/path";

type MaterialSubstanceFormProps = {
  initialValues: z.infer<typeof materialSubstanceValidator>;
  type?: "modal" | "drawer";
  open?: boolean;
  onClose: (data?: { id: string; name: string }) => void;
};

const MaterialSubstanceForm = ({
  initialValues,
  open = true,
  type = "drawer",
  onClose
}: MaterialSubstanceFormProps) => {
  const { t } = useLingui();
  const permissions = usePermissions();
  const [code, setCode] = useState<string>(initialValues.code);

  const isEditing = initialValues.id !== undefined;
  const isDisabled = isEditing
    ? !permissions.has(Permissions.Parts.Substances.Edit)
    : !permissions.has(Permissions.Parts.Substances.Create);

  // Only a modal reacts here: the page form's route handles its own result.
  // A modal closed by hand mid-save already ran onClose: skip it and the toast.
  // A failed save comes back as {} with the route's flash: no new row means it
  // failed, and the flash is its one toast, so there is no onError.
  const fetcher = useAction<PostgrestResponse<{ id: string; name: string }>>({
    onSuccess: (data) => {
      if (type !== "modal" || !open || !data.data) return;
      onClose?.();
      toast.success(t`Created material substance`);
    }
  });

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
            validator={materialSubstanceValidator}
            method="post"
            action={
              isEditing
                ? path.to.materialSubstance(initialValues.id!)
                : path.to.newMaterialSubstance
            }
            defaultValues={initialValues}
            fetcher={fetcher}
            className="flex flex-col h-full"
          >
            <ModalDrawerHeader>
              <ModalDrawerTitle>
                {isEditing ? (
                  <Trans>Edit Material Substance</Trans>
                ) : (
                  <Trans>New Material Substance</Trans>
                )}
              </ModalDrawerTitle>
            </ModalDrawerHeader>
            <ModalDrawerBody>
              <Hidden name="id" />
              <Hidden name="type" value={type} />
              <VStack spacing={4}>
                <Input name="name" label={t`Name`} characterLimit={255} />
                <InputControlled
                  name="code"
                  label={t`Code`}
                  value={code}
                  onChange={(value) =>
                    setCode(value.toUpperCase().replace(/\s/g, ""))
                  }
                  characterLimit={10}
                  helperText={t`Unique, uppercase, without spaces (max 10 characters)`}
                />
                <CustomFormFields table="materialSubstance" />
              </VStack>
            </ModalDrawerBody>
            <ModalDrawerFooter>
              <HStack>
                <Submit isDisabled={isDisabled}>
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

export default MaterialSubstanceForm;
