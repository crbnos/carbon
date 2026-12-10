// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import {
  HELP_CALL_COLORS,
  HELP_CALL_ICONS,
  type HelpCallColor,
  type HelpCallIcon
} from "@carbon/database/help-call-options";
import { ValidatedForm, useControlField } from "@carbon/form";
import {
  Button,
  cn,
  HelpCallReasonIcon,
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
import type { ReactNode } from "react";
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

type HelpCallReasonAction = Database["public"]["Enums"]["helpCallReasonAction"];

const toOptions = (values: readonly string[]) =>
  values.map((value) => ({ label: value, value }));

/**
 * Only a Call raises a help call, so only a Call notifies anyone. The field
 * stays mounted for the other actions: the save sends the whole reason, and an
 * unmounted field would clear its groups.
 */
function NotifyGroupsField() {
  const { t } = useLingui();
  const [action] = useControlField<string>("action");
  const [groupIds, setGroupIds] = useControlField<string[] | undefined>(
    "notifyGroupIds"
  );
  return (
    <VStack spacing={2} className={cn("w-full", action !== "Call" && "hidden")}>
      <Users
        name="notifyGroupIds"
        label={t`Notify groups`}
        type="employee"
        // Users keeps its picks in its own state; this keeps the warning below in step.
        onChange={(items) => setGroupIds(items.map((item) => item.id))}
      />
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

/**
 * The icon and colour pickers. Each option shows the tile it makes, with the
 * other field's current value, so the planner sees what the operator taps.
 */
function TileFields() {
  const { t } = useLingui();
  const [action] = useControlField<HelpCallReasonAction>("action");
  const [icon] = useControlField<string | undefined>("icon");
  const [color] = useControlField<string | undefined>("color");
  const iconNames: Record<HelpCallIcon, string> = {
    hand: t`Hand`,
    question: t`Question`,
    supervisor: t`Supervisor`,
    tool: t`Tool`,
    material: t`Material`,
    machine: t`Machine`,
    quality: t`Quality`,
    safety: t`Safety`
  };
  const colorNames: Record<HelpCallColor, string> = {
    gray: t`Gray`,
    blue: t`Blue`,
    green: t`Green`,
    yellow: t`Yellow`,
    orange: t`Orange`,
    red: t`Red`,
    purple: t`Purple`
  };
  const option = (value: string, name: string, tile: ReactNode) => ({
    value,
    label: (
      <span className="flex items-center gap-2">
        {tile}
        {name}
      </span>
    )
  });

  return (
    <>
      <Select
        name="icon"
        label={t`Icon`}
        options={HELP_CALL_ICONS.map((key) =>
          option(
            key,
            iconNames[key],
            <HelpCallReasonIcon
              icon={key}
              color={color ?? null}
              action={action}
            />
          )
        )}
        isClearable
      />
      <Select
        name="color"
        label={t`Colour`}
        options={HELP_CALL_COLORS.map((key) =>
          option(
            key,
            colorNames[key],
            <HelpCallReasonIcon
              icon={icon ?? null}
              color={key}
              action={action}
            />
          )
        )}
        isClearable
      />
    </>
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
                <TileFields />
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
