// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { MODULES } from "@carbon/database/access";
import type { StoredGrant } from "@carbon/database/access-write";
import { subjectGates } from "@carbon/ee/permission-grants";
import { ValidatedForm } from "@carbon/form";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Avatar,
  Button,
  HStack,
  IconButton,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  useLevelWord,
  useRouteDialog
} from "@carbon/react";
import { getTestId } from "@carbon/testing";
import { Trans, useLingui } from "@lingui/react/macro";
import { type ReactNode, useState } from "react";
import { LuX } from "react-icons/lu";
import type { z } from "zod";
import { Hidden, Select, Submit } from "~/components/Form";
import { UpgradeOverlayUpgradeButton } from "~/components/UpgradeOverlay";
import { usePermissions } from "~/hooks";
import AccessGrid from "~/modules/users/ui/components/AccessGrid.ee";
import { employeeValidator } from "~/modules/users/users.models";
import { pageLabel } from "~/modules/users/users.utils";
import { path } from "~/utils/path";

/** `admin`: the company's own Admin type (`isAdminType`). */
type EmployeeType = { id: string; name: string; admin: boolean };

type RoleGrant = StoredGrant & { employeeTypeId: string | null };

type EmployeePermissionsFormProps = {
  employee: { name: string; email: string | null; avatarUrl: string | null };
  employeeTypes: EmployeeType[];
  /** Every role's grants, so a new type shows its levels at once. */
  roleGrants: RoleGrant[];
  /** Access as saved, per page: what grew in the conversion. */
  effectiveAccess: { page: string; gained: string[] }[];
  /** An identity provider manages this person over SCIM. */
  isScimManaged?: boolean;
  /** SCIM sets the type from the person's groups, so it is read-only here. */
  isTypeSetByScim?: boolean;
  initialValues: Omit<z.infer<typeof employeeValidator>, "grants"> & {
    /** The person's own overrides. */
    grants: StoredGrant[];
  };
  /** A plan without the Permissions feature: own settings can only be removed. */
  removeOnly?: boolean;
};

/** "Module" for a module row, "Module › Page" for a page row. */
function grantLabel(grant: StoredGrant) {
  if (grant.page !== null) return pageLabel(grant.page);
  return MODULES.find((m) => m.enum === grant.module)?.label ?? grant.module;
}

/** A section's title and help, with the one action that clears the person's overrides. */
function SectionHeader({
  title,
  description,
  onReset
}: {
  title: ReactNode;
  description?: ReactNode;
  /** Shown only when there is something to reset. */
  onReset?: () => void;
}) {
  return (
    <div className="flex items-end justify-between gap-4">
      <div>
        <h3 className="text-sm font-medium">{title}</h3>
        {description ? (
          <p className="text-xs text-muted-foreground">{description}</p>
        ) : null}
      </div>
      {onReset ? (
        <Button variant="ghost" size="sm" onClick={onReset}>
          <Trans>Reset all overrides</Trans>
        </Button>
      ) : null}
    </div>
  );
}

const EmployeePermissionsForm = ({
  employee,
  employeeTypes,
  roleGrants,
  effectiveAccess,
  isScimManaged = false,
  isTypeSetByScim = false,
  initialValues,
  removeOnly = false
}: EmployeePermissionsFormProps) => {
  const { t } = useLingui();
  const levelWord = useLevelWord();
  const dialog = useRouteDialog();
  const permissions = usePermissions();
  const onClose = dialog.close;

  const canEdit = permissions.has(subjectGates("Edit").person);

  // The person's edits; the route remounts the form for another person.
  const [grants, setGrants] = useState(initialValues.grants);
  // A new type changes what is inherited; the overrides stay.
  const [employeeTypeId, setEmployeeTypeId] = useState(
    initialValues.employeeType
  );
  const type = employeeTypes.find((et) => et.id === employeeTypeId);
  const isAdmin = type?.admin ?? false;
  const inherited = roleGrants.filter((g) => g.employeeTypeId === type?.id);

  const isDirty =
    employeeTypeId !== initialValues.employeeType ||
    JSON.stringify(grants) !== JSON.stringify(initialValues.grants);
  const resetOverrides =
    grants.length > 0 && canEdit ? () => setGrants([]) : undefined;

  return (
    <Modal
      open={dialog.open}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <ModalContent size="xlarge">
        <ValidatedForm
          data-testid={getTestId("form", "employee.access")}
          validator={employeeValidator}
          method="post"
          action={path.to.employeeAccount(initialValues.id)}
          defaultValues={initialValues}
        >
          <Hidden name="id" />
          <Hidden name="expectedVersion" />
          <Hidden name="grants" value={JSON.stringify(grants)} />
          <ModalHeader>
            <div className="flex items-center gap-3">
              <Avatar
                size="sm"
                name={employee.name}
                src={employee.avatarUrl ?? undefined}
              />
              <div className="min-w-0">
                <ModalTitle className="truncate">{employee.name}</ModalTitle>
                {employee.email ? (
                  <p className="truncate text-sm text-muted-foreground">
                    {employee.email}
                  </p>
                ) : null}
              </div>
            </div>
          </ModalHeader>
          <ModalBody className="flex flex-col gap-8">
            {isScimManaged && (
              <Alert variant="info">
                <AlertTitle>
                  <Trans>Managed by your identity provider</Trans>
                </AlertTitle>
                <AlertDescription>
                  <Trans>
                    SCIM sets this person's name and active state, and their
                    employee type once groups are mapped. Change those in your
                    identity provider.
                  </Trans>
                </AlertDescription>
              </Alert>
            )}
            <Select
              name="employeeType"
              label={t`Employee Type`}
              termId="employee-permissions-employee-type-override"
              helperText={
                isTypeSetByScim
                  ? t`Set by your identity provider's group mappings`
                  : t`The type sets this person's access, and changes to it reach them too.`
              }
              options={employeeTypes.map((et) => ({
                value: et.id,
                label: et.name
              }))}
              placeholder={t`Select Employee Type`}
              isReadOnly={!canEdit || removeOnly || isTypeSetByScim}
              onChange={(option) => {
                if (option) setEmployeeTypeId(option.value);
              }}
            />

            {removeOnly ? (
              <section className="flex flex-col gap-3">
                <SectionHeader
                  title={<Trans>Own settings</Trans>}
                  description={
                    <Trans>
                      Remove a setting to give this person the type's access
                      there again. Raising or adding access needs an upgrade.
                    </Trans>
                  }
                  onReset={resetOverrides}
                />
                <ul className="divide-y rounded-lg border">
                  {grants.map((grant) => {
                    const label = grantLabel(grant);
                    return (
                      <li
                        key={`${grant.module}:${grant.page ?? ""}`}
                        className="flex items-center gap-3 px-4 py-2 text-sm"
                      >
                        <span className="min-w-0 flex-1 truncate">{label}</span>
                        <span className="text-xs text-muted-foreground">
                          {levelWord(grant.level)}
                        </span>
                        <IconButton
                          aria-label={t`Remove ${label}`}
                          title={t`Remove`}
                          icon={<LuX />}
                          variant="ghost"
                          size="sm"
                          isDisabled={!canEdit}
                          onClick={() =>
                            setGrants(
                              grants.filter(
                                (g) =>
                                  g.module !== grant.module ||
                                  g.page !== grant.page
                              )
                            )
                          }
                        />
                      </li>
                    );
                  })}
                  {grants.length === 0 ? (
                    <li className="px-4 py-6 text-center text-sm text-muted-foreground">
                      <Trans>
                        This person has no own settings. They have the type's
                        access.
                      </Trans>
                    </li>
                  ) : null}
                </ul>
                <div>
                  <UpgradeOverlayUpgradeButton />
                </div>
              </section>
            ) : (
              <section className="flex flex-col gap-3">
                <SectionHeader
                  title={<Trans>Permissions</Trans>}
                  description={
                    isAdmin ? null : (
                      <Trans>
                        Check a module to override the type on all its pages, or
                        expand it to override one page.
                      </Trans>
                    )
                  }
                  onReset={isAdmin ? undefined : resetOverrides}
                />
                <AccessGrid
                  value={grants}
                  onChange={setGrants}
                  mode={{
                    edits: "overrides",
                    inherited,
                    from: type?.name ?? t`Role`
                  }}
                  admin={isAdmin}
                  gained={Object.fromEntries(
                    effectiveAccess.map((row) => [row.page, row.gained])
                  )}
                  isDisabled={!canEdit}
                />
              </section>
            )}
          </ModalBody>
          <ModalFooter>
            <HStack>
              <Submit isDisabled={!canEdit || !isDirty}>
                <Trans>Save</Trans>
              </Submit>
              <Button size="md" variant="solid" onClick={onClose}>
                <Trans>Cancel</Trans>
              </Button>
            </HStack>
          </ModalFooter>
        </ValidatedForm>
      </ModalContent>
    </Modal>
  );
};

export default EmployeePermissionsForm;
