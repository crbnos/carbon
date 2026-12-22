// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { ValidatedForm } from "@carbon/form";
import {
  Button,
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
import type { z } from "zod";
import { Boolean, EmojiPicker, Hidden, Input, Submit } from "~/components/Form";
import { usePermissions } from "~/hooks";

import { Permissions } from "@carbon/database/access";
import { attributeCategoryValidator } from "~/modules/people/people.models";
import { path } from "~/utils/path";

type AttributeCategoryFormProps = {
  initialValues: z.infer<typeof attributeCategoryValidator>;
  open?: boolean;
  onClose: () => void;
};

const AttributeCategoryForm = ({
  initialValues,
  open = true,
  onClose
}: AttributeCategoryFormProps) => {
  const { t } = useLingui();
  const permissions = usePermissions();
  const isEditing = initialValues.id !== undefined;
  const isDisabled = isEditing
    ? !permissions.has(Permissions.People.Attributes.Edit)
    : !permissions.has(Permissions.People.Attributes.Create);

  return (
    <Drawer
      open={open}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DrawerContent>
        <ValidatedForm
          validator={attributeCategoryValidator}
          method="post"
          action={
            isEditing
              ? path.to.attributeCategory(initialValues.id!)
              : path.to.newAttributeCategory
          }
          defaultValues={initialValues}
          className="flex flex-col h-full"
        >
          <DrawerHeader>
            <DrawerTitle>
              {isEditing ? (
                <Trans>Edit Attribute Category</Trans>
              ) : (
                <Trans>New Attribute Category</Trans>
              )}
            </DrawerTitle>
          </DrawerHeader>
          <DrawerBody>
            <Hidden name="id" />
            <VStack spacing={4}>
              <EmojiPicker name="emoji" />

              <Input name="name" label={t`Category Name`} />

              <Boolean
                name="isPublic"
                label={t`Public`}
                termId="attribute-category-public"
                description={t`Visible on a user's public profile`}
                bordered
              />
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

export default AttributeCategoryForm;
