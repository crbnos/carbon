// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { error } from "@carbon/auth";
import { flash } from "@carbon/auth/session.server";
import { hasScrapApprovalRules } from "@carbon/ee/approvals/scrap.server";
import { getScimManagedUserIds } from "@carbon/ee/scim.server";
import { getLogger } from "@carbon/logger";
import { RecordOutlet, VStack } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import { msg } from "@lingui/core/macro";
import type { LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { EmployeesTable } from "~/modules/users/ui";
import type { Handle } from "~/utils/handle";
import { loadListPage } from "~/utils/list-registry/load.server";
import { employeeAccountsList } from "~/utils/list-registry/users.server";
import { path } from "~/utils/path";

const logger = getLogger("erp", "users");

export const handle: Handle = {
  breadcrumb: msg`Employees`,
  to: path.to.employeeAccounts
};

export async function loader({ request }: LoaderFunctionArgs) {
  return loadListPage(request, employeeAccountsList, {
    dataKey: "employees",
    bypassRls: true,
    // The invites and the MFA users cover the whole company, so page 1 has them.
    firstPage: async ({ api, client, companyId }) => {
      const [employeeTypes, invites, mfaUsers, scrapApproverPins, scimManaged] =
        await Promise.all([
          api.users.getEmployeeTypes({}),
          api.users.getUnrevokedInviteEmails({}),
          api.users.getUsersWithVerifiedMfa({}),
          // Scrap approvers sign with a console PIN, console mode on or off.
          hasScrapApprovalRules(client, companyId).catch((err) => {
            logger.error("Failed to read scrap approval rules", {
              error: err,
              companyId
            });
            return false;
          }),
          getScimManagedUserIds(client, companyId)
        ]);
      if (scimManaged.error) {
        logger.error("Failed to load the people SCIM manages", {
          error: scimManaged.error,
          companyId
        });
      }

      if (mfaUsers.error) {
        logger.error("Failed to load MFA status for employees", {
          error: mfaUsers.error,
          companyId
        });
      }

      if (employeeTypes.error) {
        throw redirect(
          path.to.users,
          await flash(
            request,
            error(employeeTypes.error, "Error loading employee types")
          )
        );
      }

      return {
        employeeTypes: employeeTypes.data?.rows ?? [],
        unrevokedInviteEmails: invites.data?.map((i) => i.email) ?? [],
        scrapApproverPins,
        // Surfaced rather than swallowed: a missing/stale RPC (e.g. PostgREST's
        // schema cache not yet reloaded after the migration) otherwise looks
        // exactly like "nobody has 2FA", which is a silently wrong answer.
        mfaEnrolledUserIds: mfaUsers.error
          ? []
          : ((mfaUsers.data as { userId: string }[] | null)?.map(
              (r) => r.userId
            ) ?? []),
        scimManagedUserIds: scimManaged.data
      };
    },
    onError: { redirectTo: path.to.users, message: "Error loading employees" }
  });
}

export default function UsersEmployeesRoute() {
  const {
    count,
    employees,
    infinite,
    employeeTypes,
    unrevokedInviteEmails,
    mfaEnrolledUserIds,
    scimManagedUserIds,
    scrapApproverPins
  } = useLoaderData<typeof loader>();

  return (
    <VStack spacing={0} className="h-full">
      <EmployeesTable
        data={employees}
        count={count}
        infinite={infinite}
        employeeTypes={employeeTypes}
        unrevokedInviteEmails={unrevokedInviteEmails}
        mfaEnrolledUserIds={mfaEnrolledUserIds}
        scimManagedUserIds={scimManagedUserIds}
        scrapApproverPins={scrapApproverPins}
      />
      <RecordOutlet />
    </VStack>
  );
}
