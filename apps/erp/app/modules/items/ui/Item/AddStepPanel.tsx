// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Button, HStack } from "@carbon/react";
import { Trans } from "@lingui/react/macro";
import type { ReactNode } from "react";
import { LuCirclePlus } from "react-icons/lu";
import { Submit } from "~/components/Form";

/**
 * The Bill of Process "Add Step" slot (item, quote and job): a button while closed, the step form's card while open.
 */
export function AddStepPanel({
  isOpen,
  isDisabled,
  onOpen,
  children
}: {
  isOpen: boolean;
  isDisabled: boolean;
  onOpen: () => void;
  children: ReactNode;
}) {
  if (isOpen) {
    return <div className="p-6 border rounded-lg bg-card mb-6">{children}</div>;
  }
  if (isDisabled) return null;
  return (
    <div className="flex justify-end mb-4">
      <Button onClick={onOpen} leftIcon={<LuCirclePlus />}>
        <Trans>Add Step</Trans>
      </Button>
    </div>
  );
}

/** Cancel and Save Step, inside the step form's ValidatedForm. */
export function AddStepActions({
  onCancel,
  isDisabled,
  isSubmitting
}: {
  onCancel: () => void;
  isDisabled: boolean;
  isSubmitting: boolean;
}) {
  return (
    <HStack className="w-full justify-end" spacing={2}>
      <Button variant="secondary" onClick={onCancel}>
        <Trans>Cancel</Trans>
      </Button>
      <Submit
        leftIcon={<LuCirclePlus />}
        isDisabled={isDisabled || isSubmitting}
        isLoading={isSubmitting}
      >
        <Trans>Save Step</Trans>
      </Submit>
    </HStack>
  );
}
