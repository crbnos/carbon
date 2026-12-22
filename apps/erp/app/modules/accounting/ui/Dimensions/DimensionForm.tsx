// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import { SelectControlled, ValidatedForm } from "@carbon/form";
import {
  Drawer,
  DrawerBody,
  DrawerContent,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
  HStack,
  VStack
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { useState } from "react";
import type { z } from "zod";
import { Array, Boolean, Hidden, Input, Submit } from "~/components/Form";
import { DimensionEntityTypeIcon } from "~/components/Icons";
import { usePermissions } from "~/hooks";
import {
  dimensionEntityTypes,
  dimensionValidator
} from "~/modules/accounting/accounting.models";
import { path } from "~/utils/path";
import { dimensionEntityTypeLabels } from "./entityTypeLabels";

type DimensionFormProps = {
  initialValues: z.infer<typeof dimensionValidator>;
  open?: boolean;
  onClose: () => void;
};

const DimensionForm = ({
  initialValues,
  open = true,
  onClose
}: DimensionFormProps) => {
  const { t } = useLingui();
  const permissions = usePermissions();

  const isEditing = initialValues.id !== undefined;
  const isDisabled = isEditing
    ? !permissions.has(Permissions.Accounting.Dimensions.Edit)
    : !permissions.has(Permissions.Accounting.Dimensions.Create);

  const [entityType, setEntityType] = useState<string>(
    initialValues.entityType
  );
  const isCustom = entityType === "Custom";

  const entityTypeOptions = dimensionEntityTypes.map((et) => ({
    value: et,
    label: (
      <HStack className="w-full">
        <DimensionEntityTypeIcon entityType={et} className="w-4 h-4 mr-2" />
        {t(dimensionEntityTypeLabels[et])}
      </HStack>
    )
  }));

  return (
    <Drawer
      open={open}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DrawerContent>
        <ValidatedForm
          validator={dimensionValidator}
          method="post"
          action={
            isEditing
              ? path.to.dimension(initialValues.id!)
              : path.to.newDimension
          }
          defaultValues={initialValues}
          className="flex flex-col h-full"
        >
          <DrawerHeader>
            <DrawerTitle>
              {isEditing ? (
                <Trans>Edit Dimension</Trans>
              ) : (
                <Trans>New Dimension</Trans>
              )}
            </DrawerTitle>
          </DrawerHeader>
          <DrawerBody>
            <Hidden name="id" />
            <VStack spacing={4}>
              <Input name="name" label={t`Name`} />
              <SelectControlled
                name="entityType"
                label={t`Entity Type`}
                termId="dimension-entity-type"
                isReadOnly={isEditing}
                helperText={
                  isEditing ? t`Entity type cannot be changed` : undefined
                }
                options={entityTypeOptions}
                value={entityType}
                onChange={(option) => {
                  if (option) {
                    setEntityType(option.value);
                  }
                }}
              />
              {isCustom && (
                <Array
                  name="dimensionValues"
                  label={t`Values`}
                  termId="dimension-values"
                />
              )}
              <Boolean name="active" label={t`Active`} bordered />
            </VStack>
          </DrawerBody>
          <DrawerFooter>
            <HStack>
              <Submit isDisabled={isDisabled}>
                <Trans>Save</Trans>
              </Submit>
            </HStack>
          </DrawerFooter>
        </ValidatedForm>
      </DrawerContent>
    </Drawer>
  );
};

export default DimensionForm;
