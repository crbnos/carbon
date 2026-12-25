// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { respond } from "@carbon/api/carbon.server";
import { authorize } from "@carbon/auth/auth.server";
import { Permissions } from "@carbon/database/access";
import { asWeekNumbering } from "@carbon/database/sequence-tokens";
import {
  documentFormatsSchema,
  toCompanyFormats
} from "@carbon/documents/utils";
import { validator } from "@carbon/form";
import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Copy,
  Heading,
  HStack,
  ScrollArea
} from "@carbon/react";
import { isInternalEmail } from "@carbon/utils/const";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { LuKeySquare, LuRocket } from "react-icons/lu";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Link, useLoaderData } from "react-router";
import { z } from "zod";
import { AppBarActions } from "~/components/Layout/Mobile";
import { SettingsPage } from "~/components/SettingsPage";
import { useCompanySettings, useRouteData } from "~/hooks";
import { useImplementationReopenItem } from "~/hooks/useImplementationNavItem";
import {
  companyDetailsValidator,
  sandboxRecipientsValidator,
  sequenceWeekNumberingValidator
} from "~/modules/settings/settings.models";
import type { Company as CompanyType } from "~/modules/settings/types";
import { CompanyForm } from "~/modules/settings/ui";
import { DocumentFormatsCard } from "~/modules/settings/ui/Company/DocumentFormatsCard";
import { SandboxCards } from "~/modules/settings/ui/Company/SandboxCard";
import { WeekNumberingCard } from "~/modules/settings/ui/Company/WeekNumberingCard";
import type { Handle } from "~/utils/handle";
import { path } from "~/utils/path";

export const handle: Handle = {
  breadcrumb: msg`Company`,
  to: path.to.company
};

export async function loader({ request }: LoaderFunctionArgs) {
  const { api, email } = await authorize(
    request,
    Permissions.Settings.Company.View
  );
  const change = await api.settings.getBaseCurrencyChange({});
  // Unknown blockers keep the base currency read-only.
  return {
    baseCurrencyChange: change.error ? null : change.data,
    // Shows the sandbox switch; `updateCompanySandbox` checks it again.
    isCarbonStaff: isInternalEmail(email)
  };
}

const companySettingsForm = z.discriminatedUnion("intent", [
  companyDetailsValidator.extend({ intent: z.literal("about") }),
  documentFormatsSchema.extend({ intent: z.literal("formats") }),
  sequenceWeekNumberingValidator.extend({ intent: z.literal("weekNumbering") }),
  z.object({ intent: z.literal("sandbox"), enabled: z.string().optional() }),
  sandboxRecipientsValidator.extend({
    intent: z.literal("sandboxRecipients")
  })
]);

export async function action(args: ActionFunctionArgs) {
  const input = await validator(companySettingsForm).request(args);
  if ("invalid" in input) return input.invalid;
  const { api } = await authorize(args.request);
  if (input.data.intent === "formats") {
    const { intent: _intent, ...formats } = input.data;
    return api.settings.updateCompanyFormats(formats);
  }
  if (input.data.intent === "weekNumbering") {
    return api.settings.updateSequenceSettings({
      sequenceWeekNumbering: input.data.sequenceWeekNumbering
    });
  }
  if (input.data.intent === "sandbox") {
    return api.settings.updateCompanySandbox({
      isSandbox: input.data.enabled === "true"
    });
  }
  if (input.data.intent === "sandboxRecipients") {
    return api.settings.updateSandboxRecipients({
      sandboxRecipients: input.data.sandboxRecipients ?? []
    });
  }
  const { intent: _intent, ...company } = input.data;
  const result = await api.settings.updateCompanyDetails(company);
  return respond(args.request, result).redirect(path.to.company, {
    message: "Updated company"
  });
}

export default function Company() {
  const { t } = useLingui();
  const { baseCurrencyChange, isCarbonStaff } = useLoaderData<typeof loader>();
  const routeData = useRouteData<{ company: CompanyType }>(
    path.to.authenticatedRoot
  );

  const company = routeData?.company;
  const companySettings = useCompanySettings();
  const weekNumbering = asWeekNumbering(companySettings?.sequenceWeekNumbering);
  if (!company) throw new Error("Company not found");

  // Buried reopen entry for a finished implementation hub — only present once the
  // company was enrolled and onboarding was wrapped up (status complete/archived).
  const reopenHub = useImplementationReopenItem();

  const initialValues = {
    name: company.name,
    taxId: company.taxId ?? undefined,
    vatNumber: company.vatNumber ?? undefined,
    eori: company.eori ?? undefined,
    registrationNumber: company.registrationNumber ?? undefined,
    addressLine1: company.addressLine1 ?? "",
    addressLine2: company.addressLine2 ?? undefined,
    city: company.city ?? "",
    stateProvince: company.stateProvince ?? "",
    postalCode: company.postalCode ?? "",
    countryCode: company.countryCode ?? "",
    timezone: company.timezone ?? "UTC",
    // The preview reads the row on every load; the root's company can lag,
    // and a stale base would save as a change back to it. Without a preview
    // the field stays empty and the save keeps the stored base.
    baseCurrencyCode: baseCurrencyChange?.baseCurrencyCode,
    phone: company.phone ?? undefined,
    email: company.email ?? undefined,
    website: company.website ?? undefined
  };

  return (
    <ScrollArea className="w-full h-[calc(100dvh-var(--topbar-height)-var(--content-inset))]">
      <SettingsPage className="gap-4">
        <HStack spacing={1} className="items-center max-md:hidden">
          <Heading as="h1" size="h3">
            <Trans>Company</Trans>
          </Heading>
          <Copy
            text={company.id ?? ""}
            label={t`Copy company unique identifier`}
            icon={<LuKeySquare className="size-3" />}
            variant="ghost"
            className="w-auto"
          />
        </HStack>
        <AppBarActions>
          <Copy
            text={company.id ?? ""}
            label={t`Copy company unique identifier`}
            icon={<LuKeySquare />}
            variant="ghost"
            size="lg"
          />
        </AppBarActions>
        <Card>
          <CardHeader>
            <div className="flex items-start justify-between gap-3">
              <div className="flex flex-col gap-1.5">
                <CardTitle>
                  <Trans>Basic Information</Trans>
                </CardTitle>
                <CardDescription>
                  <Trans>
                    This information will be used on document headers
                  </Trans>
                </CardDescription>
              </div>
              {reopenHub ? (
                <Button
                  asChild
                  variant="secondary"
                  size="sm"
                  leftIcon={<LuRocket />}
                  className="shrink-0"
                >
                  <Link to={reopenHub.to}>
                    <Trans>Go to implementation hub</Trans>
                  </Link>
                </Button>
              ) : null}
            </div>
          </CardHeader>
          <CardContent>
            <CompanyForm
              // @ts-expect-error
              company={initialValues}
              baseCurrencyChange={baseCurrencyChange}
            />
          </CardContent>
        </Card>
        <DocumentFormatsCard
          formats={toCompanyFormats(companySettings ?? null)}
        />
        <WeekNumberingCard weekNumbering={weekNumbering} />
        <SandboxCards
          isSandbox={company.isSandbox}
          sandboxRecipients={company.sandboxRecipients}
          isCarbonStaff={isCarbonStaff}
        />
      </SettingsPage>
    </ScrollArea>
  );
}
