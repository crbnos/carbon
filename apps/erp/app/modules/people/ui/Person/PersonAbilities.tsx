// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  HStack,
  IconButton,
  EditIcon
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { LuCirclePlus } from "react-icons/lu";
import { Link, useNavigate } from "react-router";
import { DateTime } from "~/components";
import { usePermissions } from "~/hooks";
import type { EmployeeAbility } from "~/modules/resources/types";
import { EmployeeAbilityStatus } from "~/modules/resources/ui";
import { path } from "~/utils/path";

type PersonAbilitiesProps = {
  personId: string;
  abilities: EmployeeAbility[];
};

const PersonAbilities = ({ personId, abilities }: PersonAbilitiesProps) => {
  const { t } = useLingui();
  const navigate = useNavigate();
  const permissions = usePermissions();
  const canUpdate = permissions.has(Permissions.Resources.Abilities.Edit);

  return (
    <Card>
      <CardHeader>
        <HStack className="w-full justify-between">
          <CardTitle>
            <Trans>Abilities</Trans>
          </CardTitle>
          {canUpdate && (
            <Button asChild variant="secondary" leftIcon={<LuCirclePlus />}>
              <Link to={path.to.newPersonAbility(personId)}>
                <Trans>Add Ability</Trans>
              </Link>
            </Button>
          )}
        </HStack>
      </CardHeader>
      <CardContent>
        {abilities?.length > 0 ? (
          <ul className="flex flex-col gap-4 w-full">
            {abilities.map((employeeAbility) => {
              if (
                !employeeAbility.ability ||
                Array.isArray(employeeAbility.ability)
              ) {
                return null;
              }

              const editPath = path.to.employeeAbility(
                employeeAbility.ability.id,
                employeeAbility.id
              );

              // The ability's name IS the linked process's name.
              const process = Array.isArray(employeeAbility.ability.process)
                ? employeeAbility.ability.process[0]
                : employeeAbility.ability.process;

              return (
                <li key={employeeAbility.id}>
                  <HStack className="w-full justify-between">
                    <HStack spacing={2} className="max-md:min-w-0">
                      <Link
                        className="font-medium max-md:block max-md:min-w-0 max-md:truncate max-md:leading-[2.75rem]"
                        to={editPath}
                      >
                        {process?.name}
                      </Link>
                      <EmployeeAbilityStatus
                        employeeAbility={employeeAbility}
                      />
                    </HStack>
                    <HStack spacing={2} className="max-md:shrink-0">
                      <p className="text-sm text-muted-foreground">
                        <DateTime
                          value={employeeAbility.lastTrainingDate}
                          variant="date"
                          dateOptions={{
                            month: "short",
                            year: "numeric"
                          }}
                        />
                      </p>
                      {canUpdate && (
                        <IconButton
                          aria-label={
                            process?.name
                              ? t`Edit ${process.name}`
                              : t`Edit ability`
                          }
                          variant="ghost"
                          icon={<EditIcon />}
                          onClick={() => navigate(editPath)}
                        />
                      )}
                    </HStack>
                  </HStack>
                </li>
              );
            })}
          </ul>
        ) : (
          <div className="text-muted-foreground text-center p-4 w-full">
            <Trans>No abilities added</Trans>
          </div>
        )}
      </CardContent>
    </Card>
  );
};

export default PersonAbilities;
