// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { Permissions } from "@carbon/database/access";
import {
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  ScrollArea
} from "@carbon/react";
import { msg } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { LuMoon, LuSun } from "react-icons/lu";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";
import { SettingsPage, SettingsPageHeading } from "~/components/SettingsPage";
import { useRouteData } from "~/hooks";
import {
  updateLogoDark,
  updateLogoDarkIcon,
  updateLogoLight,
  updateLogoLightIcon,
  updateLogoWatermark
} from "~/modules/settings/settings.service";
import type { Company } from "~/modules/settings/types";
import { CompanyLogoForm } from "~/modules/settings/ui";
import { maxSizeMB } from "~/modules/settings/ui/Company/CompanyLogoForm";
import type { Handle } from "~/utils/handle";
import { path } from "~/utils/path";

export const handle: Handle = {
  breadcrumb: msg`Logos`,
  to: path.to.logos
};

const TARGET_UPDATERS = {
  logoLight: updateLogoLight,
  logoDark: updateLogoDark,
  logoLightIcon: updateLogoLightIcon,
  logoDarkIcon: updateLogoDarkIcon,
  logoWatermark: updateLogoWatermark
} as const;

type LogoTarget = keyof typeof TARGET_UPDATERS;

export async function action({ request }: ActionFunctionArgs) {
  const { companyId } = await authorize(
    request,
    Permissions.Settings.Logos.Edit
  );

  const formData = await request.formData();
  const target = formData.get("target");
  const logoPath = formData.get("path") as string | null;

  if (typeof target !== "string" || !(target in TARGET_UPDATERS)) {
    return data({ error: "Invalid target" }, { status: 400 });
  }

  // Settings → Company owns the company row: written as the system, after
  // this page's permission, for this company only.
  const { error } = await TARGET_UPDATERS[target as LogoTarget](
    getCarbonServiceRole(),
    companyId,
    logoPath
  );
  if (error) return data({ error: "Failed to update logo" }, { status: 500 });

  return { success: true };
}

export default function LogosRoute() {
  const routeData = useRouteData<{ company: Company }>(
    path.to.authenticatedRoot
  );

  const company = routeData?.company;
  if (!company) throw new Error("Company not found");

  return (
    <ScrollArea className="w-full h-[calc(100dvh-var(--topbar-height)-var(--content-inset))]">
      <SettingsPage>
        <div className="flex w-full justify-between items-center gap-1 max-md:justify-end">
          <SettingsPageHeading>
            <Trans>Logos</Trans>
          </SettingsPageHeading>
          <Badge variant="outline">{maxSizeMB}MB limit</Badge>
        </div>

        <div className="grid grid-cols-2 gap-4 w-full max-md:grid-cols-1">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <LuSun /> <Trans>Mark Light Mode</Trans>
              </CardTitle>
              <CardDescription>
                <Trans>
                  Used in the navigation and on documents like sales orders
                </Trans>
              </CardDescription>
            </CardHeader>
            <CardContent>
              <CompanyLogoForm company={company} target="logoLightIcon" />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <LuMoon /> <Trans>Mark Dark Mode</Trans>
              </CardTitle>
              <CardDescription>
                <Trans>Used in the navigation in dark mode</Trans>
              </CardDescription>
            </CardHeader>
            <CardContent>
              <CompanyLogoForm company={company} target="logoDarkIcon" />
            </CardContent>
          </Card>
        </div>
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <LuSun /> <Trans>Wordmark Light Mode</Trans>
            </CardTitle>
            <CardDescription>
              <Trans>Used on the home screen and digital quotes</Trans>
            </CardDescription>
          </CardHeader>
          <CardContent>
            <CompanyLogoForm company={company} target="logoLight" />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <LuMoon /> <Trans>Wordmark Dark Mode</Trans>
            </CardTitle>
            <CardDescription>
              <Trans>Used on the home screen in dark mode</Trans>
            </CardDescription>
          </CardHeader>
          <CardContent>
            <CompanyLogoForm company={company} target="logoDark" />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Trans>PDF Watermark</Trans>
            </CardTitle>
            <CardDescription>
              <Trans>
                Shown as a faint background behind every page of generated PDFs
              </Trans>
            </CardDescription>
          </CardHeader>
          <CardContent>
            <CompanyLogoForm company={company} target="logoWatermark" />
          </CardContent>
        </Card>
      </SettingsPage>
    </ScrollArea>
  );
}
