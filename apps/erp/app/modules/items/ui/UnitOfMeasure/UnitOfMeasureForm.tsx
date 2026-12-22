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
import { getTestId } from "@carbon/testing";
import { Trans, useLingui } from "@lingui/react/macro";
import type { PostgrestSingleResponse } from "@supabase/supabase-js";
import { useState } from "react";
import type { z } from "zod";
import {
  Boolean,
  CustomFormFields,
  Hidden,
  Input,
  InputControlled,
  Submit
} from "~/components/Form";
import { usePermissions } from "~/hooks";
import {
  EACH_UNIT_OF_MEASURE_CODE,
  unitOfMeasureValidator
} from "~/modules/items/items.models";
import { path } from "~/utils/path";

type UnitOfMeasureFormProps = {
  initialValues: z.infer<typeof unitOfMeasureValidator>;
  type?: "modal" | "drawer";
  open?: boolean;
  onClose: (data?: { id: string; name: string }) => void;
  /** Called with the new unit once the modal form has created it. */
  onCreated?: (unit: { code: string; name: string }) => void;
};

const UnitOfMeasureForm = ({
  initialValues,
  open = true,
  type = "drawer",
  onClose,
  onCreated
}: UnitOfMeasureFormProps) => {
  const permissions = usePermissions();
  const { t } = useLingui();
  const [code, setCode] = useState<string>(initialValues.code);

  // Only a modal reacts here: the page form's route handles its own result.
  // A modal closed by hand mid-save already ran onClose: skip it and the toast.
  // A failed save comes back as {} with the route's flash: no new row means it
  // failed, and the flash is its one toast, so there is no onError.
  const fetcher = useAction<
    PostgrestSingleResponse<{ id: string; code: string; name: string }>
  >({
    onSuccess: (data) => {
      if (type !== "modal" || !open || !data.data) return;
      if (initialValues.id === undefined)
        onCreated?.({ code: data.data.code, name: data.data.name });
      // With the new unit: a picker that opened the modal does not reopen.
      onClose?.({ id: data.data.id, name: data.data.name });
      toast.success(t`Created unit of measure`);
    }
  });

  const isEditing = initialValues.id !== undefined;
  // Each is built in: the database refuses to rename it (custom fields stay
  // editable).
  const isBuiltIn =
    isEditing && initialValues.code === EACH_UNIT_OF_MEASURE_CODE;
  const isDisabled = isEditing
    ? !permissions.has(Permissions.Parts.Units.Edit)
    : !permissions.has(Permissions.Parts.Units.Create);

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
            data-testid={getTestId("form", "unitOfMeasure")}
            validator={unitOfMeasureValidator}
            method="post"
            action={isEditing ? path.to.uom(initialValues.id!) : path.to.newUom}
            defaultValues={initialValues}
            fetcher={fetcher}
            className="flex flex-col h-full"
          >
            <ModalDrawerHeader>
              <ModalDrawerTitle>
                {isEditing ? t`Edit Unit of Measure` : t`New Unit of Measure`}
              </ModalDrawerTitle>
            </ModalDrawerHeader>
            <ModalDrawerBody>
              <Hidden name="id" />
              <Hidden name="type" value={type} />
              <VStack spacing={4}>
                <Input
                  name="name"
                  label={t`Unit of Measure`}
                  characterLimit={50}
                  isReadOnly={isBuiltIn}
                  helperText={
                    isBuiltIn
                      ? t`Each is built in and can't be renamed or deleted`
                      : undefined
                  }
                />
                <InputControlled
                  name="code"
                  label={t`Code`}
                  value={code}
                  // Case is kept: SI symbols such as kg and mm are lowercase.
                  onChange={(value) => setCode(value.replace(/\s/g, ""))}
                  characterLimit={10}
                  isReadOnly={isBuiltIn}
                  helperText={
                    isBuiltIn
                      ? undefined
                      : t`Unique, without spaces (max 10 characters), such as kg or BX`
                  }
                />
                {isBuiltIn ? (
                  <Hidden name="active" value="on" />
                ) : (
                  <Boolean
                    name="active"
                    label={t`Active`}
                    description={t`Inactive units are not offered when choosing a unit`}
                  />
                )}
                <CustomFormFields table="unitOfMeasure" />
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

export default UnitOfMeasureForm;
