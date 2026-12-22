// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { anyOf, ITEM_PAGES } from "@carbon/database/access";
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
  useRouteDialog,
  VStack
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { useParams } from "react-router";
import type { z } from "zod";
import { Customer, Hidden, Input, Submit } from "~/components/Form";
import { usePermissions } from "~/hooks";
import { customerPartValidator } from "~/modules/items/items.models";
import { path } from "~/utils/path";

type CustomerPartFormProps = {
  initialValues: z.infer<typeof customerPartValidator> & {
    readableId: string;
  };
};

const CustomerPartForm = ({ initialValues }: CustomerPartFormProps) => {
  const permissions = usePermissions();
  const dialog = useRouteDialog();
  const { t } = useLingui();
  const { itemId } = useParams();
  if (!itemId) throw new Error("itemId not found");

  const isEditing = initialValues.id !== undefined;
  const isDisabled = isEditing
    ? !permissions.has(anyOf(ITEM_PAGES, "Edit"))
    : !permissions.has(anyOf(ITEM_PAGES, "Create"));

  const onClose = dialog.close;

  return (
    <Drawer
      open={dialog.open}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DrawerContent>
        <ValidatedForm
          defaultValues={initialValues}
          validator={customerPartValidator}
          method="post"
          action={isEditing ? undefined : path.to.newCustomerPart(itemId)}
          className="flex flex-col h-full"
        >
          <DrawerHeader>
            <DrawerTitle>
              {isEditing ? t`Edit Customer Part` : t`New Customer Part`}
            </DrawerTitle>
          </DrawerHeader>
          <DrawerBody>
            <Hidden name="id" />
            <Hidden name="itemId" />

            <VStack spacing={4}>
              <Input name="readableId" label={t`Part ID`} isDisabled />
              <Customer name="customerId" label={t`Customer`} />
              <Input
                name="customerPartId"
                label={t`Customer Part ID`}
                termId="customer-part-id"
              />
              <Input
                name="customerPartRevision"
                label={t`Customer Part Revision`}
                termId="customer-part-revision"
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

export default CustomerPartForm;
