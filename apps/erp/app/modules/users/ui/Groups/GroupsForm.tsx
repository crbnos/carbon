// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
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
import { getTestId } from "@carbon/testing";
import { Trans, useLingui } from "@lingui/react/macro";
import type { z } from "zod";
import { Hidden, Input, Submit, Users } from "~/components/Form";
import { usePermissions } from "~/hooks";
import { groupValidator } from "~/modules/users/users.models";
import { path } from "~/utils/path";

type GroupFormProps = {
  initialValues: z.infer<typeof groupValidator>;
};

const GroupForm = ({ initialValues }: GroupFormProps) => {
  const { t } = useLingui();
  const permissions = usePermissions();
  const dialog = useRouteDialog();
  const onClose = dialog.close;

  const isEditing = !!initialValues.id;

  const isDisabled = isEditing
    ? !permissions.has(Permissions.Users.Groups.Edit)
    : !permissions.has(Permissions.Users.Groups.Create);

  return (
    <Drawer
      open={dialog.open}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DrawerContent>
        <ValidatedForm
          data-testid={getTestId("form", "group")}
          validator={groupValidator}
          method="post"
          action={
            isEditing ? path.to.group(initialValues.id) : path.to.newGroup
          }
          defaultValues={initialValues}
          className="flex flex-col h-full"
        >
          <DrawerHeader>
            <DrawerTitle>
              {isEditing ? <Trans>Edit Group</Trans> : <Trans>New Group</Trans>}
            </DrawerTitle>
          </DrawerHeader>
          <DrawerBody>
            <Hidden name="id" />
            <VStack spacing={4}>
              <Input name="name" label={t`Group Name`} />
              <Users
                name="selections"
                selectionsMaxHeight={"calc(100vh - 330px)"}
                label={t`Group Members`}
                termId="group-members"
                verbose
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

export default GroupForm;
