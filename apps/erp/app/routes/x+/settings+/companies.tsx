// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { flags } from "@carbon/env/flags.server";
import {
  HStack,
  RecordOutlet,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger
} from "@carbon/react";
import { isInternalEmail } from "@carbon/utils/const";
import { redirect } from "@carbon/utils/redirect";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useCallback } from "react";
import type { LoaderFunctionArgs } from "react-router";
import { useLoaderData, useNavigate, useSearchParams } from "react-router";
import { New } from "~/components";
import { SettingsPageHeading } from "~/components/SettingsPage";
import { usePersistentPageTab } from "~/hooks/usePersistentPageTab";
import { getSubsidiaries } from "~/modules/settings/settings.service";
import {
  CompaniesListView,
  CompaniesTreeView
} from "~/modules/settings/ui/Companies";
import type { Handle } from "~/utils/handle";
import { path } from "~/utils/path";
import { revalidateIgnoringTabDisplay } from "~/utils/revalidate";

export const handle: Handle = {
  breadcrumb: msg`Companies`,
  to: path.to.companies
};

export const shouldRevalidate = revalidateIgnoringTabDisplay;

export async function loader({ request }: LoaderFunctionArgs) {
  const { companyGroupId, companyId, email } = await authorize(
    request,
    Permissions.Settings.Companies.View
  );

  // Multi-company management: Carbon staff, and the companies the
  // `multi-company-management` flag turns it on for.
  // Home, not Settings: Settings opens on the first page the person can
  // view, which may be this one, and would loop.
  if (
    !isInternalEmail(email) &&
    !(await flags.bool("multi-company-management", { companyId, email }))
  ) {
    throw redirect(path.to.authenticatedRoot);
  }

  const companies = await getSubsidiaries(
    getCarbonServiceRole(),
    companyGroupId
  );

  if (companies.error) {
    throw redirect(
      path.to.settings,
      await flash(request, error(companies.error, "Failed to load companies"))
    );
  }

  return {
    companies: companies.data ?? []
  };
}

export default function SubsidiariesRoute() {
  const { t } = useLingui();
  const [, setSearchParams] = useSearchParams();
  const [activeTab, setActiveTab] = usePersistentPageTab(
    "view",
    ["tree", "list"],
    "tree",
    "tab"
  );
  const { companies } = useLoaderData<typeof loader>();
  const navigate = useNavigate();

  const handleDelete = useCallback(
    (id: string) => {
      navigate(path.to.deleteCompany(id));
    },
    [navigate]
  );

  const handleAddChild = useCallback(
    (parentId: string) => {
      navigate(`${path.to.newCompanyInGroup}?parentId=${parentId}`);
    },
    [navigate]
  );

  return (
    <Tabs
      value={activeTab}
      onValueChange={(tab) => {
        setActiveTab(tab);
        setSearchParams(
          (previous) => {
            const next = new URLSearchParams(previous);
            if (tab === "list") next.set("tab", "list");
            else next.delete("tab");
            return next;
          },
          { replace: true, preventScrollReset: true }
        );
      }}
      className="w-full"
    >
      <div className="flex px-4 py-3 items-center space-x-4 justify-between bg-card border-b border-border w-full max-md:justify-start max-md:p-0 max-md:border-b-0">
        <SettingsPageHeading>
          <Trans>Companies</Trans>
        </SettingsPageHeading>
        <HStack className="max-md:w-full">
          <TabsList>
            <TabsTrigger value="tree">Tree View</TabsTrigger>
            <TabsTrigger value="list">List View</TabsTrigger>
          </TabsList>
          <New
            label={t`Company`}
            to={path.to.newCompanyInGroup}
            variant="primary"
          />
        </HStack>
      </div>

      <TabsContent value="tree">
        <CompaniesTreeView
          // @ts-expect-error
          companies={companies}
          onDelete={handleDelete}
          onAddChild={handleAddChild}
        />
      </TabsContent>

      <TabsContent value="list">
        <CompaniesListView
          // @ts-expect-error
          companies={companies}
          onDelete={handleDelete}
          onAddChild={handleAddChild}
        />
      </TabsContent>

      <RecordOutlet />
    </Tabs>
  );
}
