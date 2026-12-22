// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  Card,
  CardAttribute,
  CardAttributeLabel,
  CardAttributes,
  CardAttributeValue,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  HStack,
  useDisclosure,
  useViewport
} from "@carbon/react";
import { Trans } from "@lingui/react/macro";
// import { LuHistory } from "react-icons/lu";
import { useParams } from "react-router";
import { Avatar, DateTime } from "~/components";
import { AuditLogDrawer } from "~/components/AuditLog";
import { Enumerable } from "~/components/Enumerable";
import { useRouteData, useUser } from "~/hooks";
import type { EmployeeSummary } from "~/modules/people/types";
import { path } from "~/utils/path";

const PersonHeader = () => {
  const { personId } = useParams();
  if (!personId) throw new Error("personId not found");

  const { company } = useUser();
  const auditDrawer = useDisclosure();
  const { isPhone } = useViewport();
  const routeData = useRouteData<{ employeeSummary: EmployeeSummary }>(
    path.to.person(personId)
  );

  return (
    <>
      <Card>
        <HStack className="justify-between items-center p-6 pl-0">
          <CardHeader className="pt-0">
            <CardTitle
              // The record page's heading.
              aria-level={1}
              className="font-headline text-2xl"
            >
              {routeData?.employeeSummary?.name}
            </CardTitle>
            <CardDescription>
              {routeData?.employeeSummary?.title}
            </CardDescription>
          </CardHeader>
          <Avatar
            size="lg"
            name={routeData?.employeeSummary?.name ?? undefined}
            path={routeData?.employeeSummary?.avatarUrl}
          />
        </HStack>
        <CardContent>
          <CardAttributes>
            <CardAttribute>
              <CardAttributeLabel>
                <Trans>Department</Trans>
              </CardAttributeLabel>
              <CardAttributeValue>
                {routeData?.employeeSummary?.departmentName}
              </CardAttributeValue>
            </CardAttribute>
            <CardAttribute>
              <CardAttributeLabel>
                <Trans>Location</Trans>
              </CardAttributeLabel>
              <CardAttributeValue>
                <Enumerable
                  value={routeData?.employeeSummary?.locationName ?? null}
                />
              </CardAttributeValue>
            </CardAttribute>
            <CardAttribute>
              <CardAttributeLabel>
                <Trans>Manager</Trans>
              </CardAttributeLabel>
              <CardAttributeValue>
                {routeData?.employeeSummary?.managerName ||
                  (isPhone ? "—" : null)}
              </CardAttributeValue>
            </CardAttribute>
            <CardAttribute>
              <CardAttributeLabel>
                <Trans>Start Date</Trans>
              </CardAttributeLabel>
              <CardAttributeValue>
                <DateTime
                  value={routeData?.employeeSummary?.startDate}
                  variant="date"
                />
              </CardAttributeValue>
            </CardAttribute>
          </CardAttributes>
        </CardContent>
      </Card>
      <AuditLogDrawer
        isOpen={auditDrawer.isOpen}
        onClose={auditDrawer.onClose}
        entityType="employee"
        entityId={personId}
        companyId={company.id}
      />
    </>
  );
};

export default PersonHeader;
