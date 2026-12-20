// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import type { StoredGrant } from "@carbon/database/access-write";
import { subjectGates } from "@carbon/ee/permission-grants";
import { ValidatedForm } from "@carbon/form";
import {
  Button,
  HStack,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  useRouteDialog
} from "@carbon/react";
import { getTestId } from "@carbon/testing";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { Link } from "react-router";
import type { z } from "zod";
import { Hidden, Input, Submit } from "~/components/Form";
import { Confirm } from "~/components/Modals";
import { usePermissions } from "~/hooks";
import { employeeTypeValidator } from "~/modules/users/users.models";
import { path } from "~/utils/path";
import AccessGrid from "../components/AccessGrid.ee";
import AccessHolders from "./AccessHolders.ee";

type EmployeeTypeFormProps = {
  initialValues: Omit<z.infer<typeof employeeTypeValidator>, "grants"> & {
    grants: StoredGrant[];
  };
  /** The Admin type has Full on every module, whatever its grants say. It is read-only. */
  isAdmin?: boolean;
  /** How many active members of the type have their own settings. */
  overrideCount?: number;
  /** Per module or page id, what the role gained when permissions became levels. */
  convertedGrowth?: { id: string; gained: string[] }[];
};

const EmployeeTypeForm = ({
  initialValues,
  isAdmin = false,
  overrideCount = 0,
  convertedGrowth = []
}: EmployeeTypeFormProps) => {
  const { t } = useLingui();
  const userPermissions = usePermissions();
  const dialog = useRouteDialog();
  const onClose = dialog.close;

  // The grants being edited; the route remounts the form for another type.
  const [grants, setGrants] = useState(initialValues.grants);
  const [confirmingReset, setConfirmingReset] = useState(false);

  const isEditing = initialValues.id !== undefined;
  // Creating a type writes its grants too, so it asks Edit like an edit.
  const isDisabled = !userPermissions.has(subjectGates("Edit").role);
  // Overrides don't apply on the Admin type, so its count says nothing.
  const overrides = isEditing && !isAdmin ? overrideCount : 0;
  const overridesPath = initialValues.id
    ? path.to.employeeTypeOverrides(initialValues.id)
    : "";
  // A reset writes each person's own settings, as the bulk edit does.
  const canReset = userPermissions.has(subjectGates("Edit").person);

  return (
    <Modal
      open={dialog.open}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <ModalContent size="xlarge">
        <ValidatedForm
          data-testid={getTestId("form", "employeeType")}
          validator={employeeTypeValidator}
          method="post"
          action={
            isEditing
              ? path.to.employeeType(initialValues.id!)
              : path.to.newEmployeeType
          }
          defaultValues={initialValues}
        >
          <Hidden name="id" />
          <Hidden name="expectedVersion" />
          <Hidden name="grants" value={JSON.stringify(grants)} />
          <ModalHeader>
            <ModalTitle>
              {isEditing ? (
                <Trans>Edit Employee Type</Trans>
              ) : (
                <Trans>New Employee Type</Trans>
              )}
            </ModalTitle>
          </ModalHeader>
          <ModalBody className="flex flex-col gap-8">
            <Input
              name="name"
              label={t`Employee Type`}
              placeholder={t`e.g. Warehouse Supervisor`}
              isDisabled={isAdmin}
            />

            <section className="flex flex-col gap-3">
              <div>
                <h3 className="text-sm font-medium">
                  <Trans>Permissions</Trans>
                </h3>
                <p className="text-xs text-muted-foreground">
                  {isAdmin ? (
                    <Trans>Create a new role for different access.</Trans>
                  ) : overrides > 0 ? (
                    <Trans>
                      Set module-level access, then expand a module to fine-tune
                      each of its pages. A change reaches everyone with this
                      type on their next request, except{" "}
                      <Link to={overridesPath} className="underline">
                        <Plural
                          value={overrides}
                          one="# person"
                          other="# people"
                        />
                      </Link>{" "}
                      with their own settings.
                    </Trans>
                  ) : (
                    <Trans>
                      Set module-level access, then expand a module to fine-tune
                      each of its pages. A change reaches everyone with this
                      type on their next request.
                    </Trans>
                  )}
                </p>
              </div>
              {overrides > 0 ? (
                <div className="flex items-center justify-between gap-4 rounded-lg bg-muted px-4 py-2 text-sm">
                  <Link to={overridesPath} className="tabular-nums underline">
                    <Plural
                      value={overrides}
                      one="# person has their own settings"
                      other="# people have their own settings"
                    />
                  </Link>
                  {canReset ? (
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => setConfirmingReset(true)}
                    >
                      <Trans>Reset all to role</Trans>
                    </Button>
                  ) : null}
                </div>
              ) : null}
              <AccessGrid
                value={grants}
                onChange={setGrants}
                termId="employee-type-default-permissions"
                admin={isAdmin}
                gained={Object.fromEntries(
                  convertedGrowth.map((row) => [row.id, row.gained])
                )}
                isDisabled={isDisabled}
              />
            </section>

            {isEditing ? <AccessHolders /> : null}
          </ModalBody>
          <ModalFooter>
            <HStack>
              {isAdmin ? null : (
                <Submit isDisabled={isDisabled}>
                  <Trans>Save</Trans>
                </Submit>
              )}
              <Button size="md" variant="solid" onClick={onClose}>
                {isAdmin ? <Trans>Close</Trans> : <Trans>Cancel</Trans>}
              </Button>
            </HStack>
          </ModalFooter>
        </ValidatedForm>
        {/* Outside the form: its own form must not submit this one. */}
        <Confirm
          action={overridesPath}
          isOpen={confirmingReset}
          title={t`Reset all to role`}
          text={t`Every person on this type loses their own settings and gets the type's access. It runs in the background, and you get a notification when it ends.`}
          confirmText={t`Reset all to role`}
          confirmVariant="destructive"
          onCancel={() => setConfirmingReset(false)}
          onSubmit={() => setConfirmingReset(false)}
        />
      </ModalContent>
    </Modal>
  );
};

export default EmployeeTypeForm;
