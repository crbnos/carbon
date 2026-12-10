// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  HELP_CALL_COLORS,
  HELP_CALL_ICONS
} from "@carbon/database/help-call-options";
import { ValidatedForm, useControlField } from "@carbon/form";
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
  VStack
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import type { z } from "zod";
import {
  Boolean,
  Hidden,
  Input,
  Number,
  Select,
  Submit,
  Users
} from "~/components/Form";
import { usePermissions } from "~/hooks";
import { path } from "~/utils/path";
import {
  helpCallReasonActions,
  helpCallReasonValidator
} from "../../production.models";

type HelpCallReasonFormProps = {
  initialValues: z.infer<typeof helpCallReasonValidator>;
  open?: boolean;
  onClose: () => void;
};

const toOptions = (values: readonly string[]) =>
  values.map((value) => ({ label: value, value }));

/** Only a Call raises a help call, so only a Call notifies anyone. */
function NotifyGroupsField() {
  const { t } = useLingui();
  const [action] = useControlField<string>("action");
  const [groupIds] = useControlField<string[] | undefined>("notifyGroupIds");
  if (action !== "Call") return null;
  return (
    <VStack spacing={2} className="w-full">
      <Users name="notifyGroupIds" label={t`Notify groups`} type="employee" />
      {!groupIds?.length && (
        <p className="text-sm text-muted-foreground">
          <Trans>
            Nobody gets a notification for this reason. Calls show on the board
            only.
          </Trans>
        </p>
      )}
    </VStack>
  );
}

const HelpCallReasonForm = ({
  initialValues,
  open = true,
  onClose
}: HelpCallReasonFormProps) => {
  const permissions = usePermissions();
  const { t } = useLingui();

  const isEditing = initialValues.id !== undefined;
  const isDisabled = isEditing
    ? !permissions.has({ "production.helpCallReasons": "Edit" })
    : !permissions.has({ "production.helpCallReasons": "Create" });

  return (
    <ModalDrawerProvider type="drawer">
      <ModalDrawer
        open={open}
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
      >
        <ModalDrawerContent>
          <ValidatedForm
            validator={helpCallReasonValidator}
            method="post"
            action={
              isEditing
                ? path.to.helpCallReason(initialValues.id!)
                : path.to.newHelpCallReason
            }
            defaultValues={initialValues}
            className="flex flex-col h-full"
          >
            <ModalDrawerHeader>
              <ModalDrawerTitle>
                {isEditing ? (
                  <Trans>Edit Help Call Reason</Trans>
                ) : (
                  <Trans>New Help Call Reason</Trans>
                )}
              </ModalDrawerTitle>
            </ModalDrawerHeader>
            <ModalDrawerBody>
              <Hidden name="id" />
              <VStack spacing={4}>
                <Input name="name" label={t`Name`} />
                <Select
                  name="action"
                  label={t`Action`}
                  options={toOptions(helpCallReasonActions)}
                />
                <NotifyGroupsField />
                <Select
                  name="icon"
                  label={t`Icon`}
                  options={toOptions(HELP_CALL_ICONS)}
                  isClearable
                />
                <Select
                  name="color"
                  label={t`Colour`}
                  options={toOptions(HELP_CALL_COLORS)}
                  isClearable
                />
                <Number name="sortOrder" label={t`Sort order`} minValue={0} />
                <Boolean name="active" label={t`Active`} />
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

export default HelpCallReasonForm;
