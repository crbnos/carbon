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
import type { z } from "zod";
import { Hidden, Input, Submit } from "~/components/Form";
import Shape from "~/components/Form/Shape";
import { usePermissions } from "~/hooks";
import { materialDimensionValidator } from "~/modules/items/items.models";
import { path } from "~/utils/path";

type MaterialDimensionFormProps = {
  initialValues: z.infer<typeof materialDimensionValidator>;
  type?: "modal" | "drawer";
  open?: boolean;
  onClose: (data?: { id: string; name: string }) => void;
};

const MaterialDimensionForm = ({
  initialValues,
  open = true,
  type = "drawer",
  onClose
}: MaterialDimensionFormProps) => {
  const { t } = useLingui();
  const permissions = usePermissions();

  const isEditing = initialValues.id !== undefined;
  const isDisabled = isEditing
    ? !permissions.has(Permissions.Parts.Dimensions.Edit)
    : !permissions.has(Permissions.Parts.Dimensions.Create);

  // Only a modal reacts here: the page form's route handles its own result.
  // A modal closed by hand mid-save already ran onClose: skip it and the toast.
  // A failed save comes back as {} with the route's flash: no new row means it
  // failed, and the flash is its one toast, so there is no onError.
  const fetcher = useAction<PostgrestResponse<{ id: string; name: string }>>({
    onSuccess: (data) => {
      if (type !== "modal" || !open || !data.data) return;
      onClose?.();
      toast.success(t`Created material dimension`);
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
            validator={materialDimensionValidator}
            method="post"
            action={
              isEditing
                ? path.to.materialDimension(initialValues.id!)
                : path.to.newMaterialDimension
            }
            defaultValues={initialValues}
            fetcher={fetcher}
            className="flex flex-col h-full"
          >
            <ModalDrawerHeader>
              <ModalDrawerTitle>
                {isEditing ? (
                  <Trans>Edit Material Dimension</Trans>
                ) : (
                  <Trans>New Material Dimension</Trans>
                )}
              </ModalDrawerTitle>
            </ModalDrawerHeader>
            <ModalDrawerBody>
              <Hidden name="id" />
              <Hidden name="type" value={type} />
              <VStack spacing={4}>
                <Shape name="materialFormId" label={t`Shape`} />
                <Input name="name" label={t`Name`} />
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

export default MaterialDimensionForm;
