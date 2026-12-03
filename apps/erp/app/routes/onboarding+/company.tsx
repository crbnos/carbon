// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { ValidatedForm, validationError, validator } from "@carbon/form";
import {
  Button,
  CardFooter,
  CardHeader,
  CardTitle,
  HStack,
  PrefetchLink,
  VStack
} from "@carbon/react";
import { getTestId } from "@carbon/testing";
import { redirect } from "@carbon/utils/redirect";
import { getLocalTimeZone } from "@internationalized/date";
import { type ActionFunctionArgs, useLoaderData } from "react-router";
import {
  OnboardingCard,
  OnboardingCardContent,
  onboardingFormClassName
} from "~/components";
import {
  AddressAutocomplete,
  Currency,
  Hidden,
  Input,
  Submit,
  Timezone
} from "~/components/Form";
import { CountriesProvider } from "~/components/Form/Country";
import { TimezonesProvider } from "~/components/Form/Timezone";
import { CurrenciesProvider, useOnboarding } from "~/hooks";
import { addressValidator } from "~/modules/settings/settings.models";
import { getCompany } from "~/modules/settings/settings.service";
import {
  getOnboardingDraft,
  getTimezoneNames,
  setOnboardingDraft
} from "~/modules/shared/shared.service";
import { ONBOARDING_SHORTCUTS } from "~/shortcuts";
import { path } from "~/utils/path";

export async function loader({ request }: ActionFunctionArgs) {
  const { api, client, companyId } = await authorize(
    request,
    {},
    {
      // A user with no company role yet (self-signup, first admin) runs
      // onboarding: it acts on their own account.
      allowPortalAccounts: true
    }
  );

  const [company, draft] = await Promise.all([
    getCompany(client, companyId ?? 1),
    getOnboardingDraft(request)
  ]);
  // The pickers' own APIs need a company, which a user being onboarded does
  // not have yet: refused, they would end the session. These lists are the
  // same for everyone.
  const [countries, currencies, timezones] = await Promise.all([
    api.shared.getCountries({}),
    api.shared.getCurrencyCodes({}),
    getTimezoneNames(client)
  ]);
  const lists = {
    countries: countries.data ?? [],
    // A new company group has set no currency's decimals yet.
    currencies: (currencies.data ?? []).map((currency) => ({
      ...currency,
      decimalPlaces: null
    })),
    timezones: timezones.data ?? []
  };

  if (company.error || !company.data) {
    return { company: null, draft, lists };
  }

  return { company: company.data, draft, lists };
}

export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  await authorize(
    request,
    {},
    {
      // A user with no company role yet (self-signup, first admin) runs
      // onboarding: it acts on their own account.
      allowPortalAccounts: true
    }
  );

  const formData = await request.formData();

  const validation = await validator(addressValidator).validate(formData);

  if (validation.error) {
    return validationError(validation.error);
  }

  const { next, ...companyData } = validation.data;

  // The next (data-choice) step creates the company; stash this step's input
  // for it.
  const draftCookie = await setOnboardingDraft(request, {
    company: companyData
  });

  throw redirect(next || path.to.onboarding.root, {
    headers: [["Set-Cookie", draftCookie]]
  });
}

export default function OnboardingCompany() {
  const { company, draft, lists } = useLoaderData<typeof loader>();
  const { next, previous } = useOnboarding();

  const initialValues = {
    name: company?.name ?? draft?.company?.name ?? "",
    addressLine1: company?.addressLine1 ?? draft?.company?.addressLine1 ?? "",
    addressLine2: company?.addressLine2 ?? draft?.company?.addressLine2 ?? "",
    city: company?.city ?? draft?.company?.city ?? "",
    stateProvince:
      company?.stateProvince ?? draft?.company?.stateProvince ?? "",
    postalCode: company?.postalCode ?? draft?.company?.postalCode ?? "",
    countryCode: company?.countryCode ?? draft?.company?.countryCode ?? "US",
    baseCurrencyCode:
      company?.baseCurrencyCode ?? draft?.company?.baseCurrencyCode ?? "USD",
    // Browser timezone is the best guess for the HQ at onboarding time
    timezone:
      company?.timezone ?? draft?.company?.timezone ?? getLocalTimeZone(),
    website: company?.website ?? draft?.company?.website ?? ""
  };

  return (
    <CountriesProvider value={lists.countries}>
      <CurrenciesProvider value={lists.currencies}>
        <TimezonesProvider value={lists.timezones}>
          <OnboardingCard>
            <ValidatedForm
              data-testid={getTestId("form", "onboarding.company")}
              validator={addressValidator}
              defaultValues={initialValues}
              method="post"
              className={onboardingFormClassName}
            >
              <CardHeader>
                <CardTitle>Now let's set up your company</CardTitle>
              </CardHeader>
              <OnboardingCardContent>
                <Hidden name="next" value={next} />
                <VStack spacing={4}>
                  <Input autoFocus name="name" label="Company Name" />
                  <AddressAutocomplete />
                  <Timezone name="timezone" label="Timezone" />
                  <Input name="website" label="Website" />
                  <Currency name="baseCurrencyCode" label="Base Currency" />
                </VStack>
              </OnboardingCardContent>

              <CardFooter>
                <HStack>
                  <Button
                    variant="solid"
                    isDisabled={!previous}
                    size="md"
                    asChild
                    tabIndex={-1}
                  >
                    <PrefetchLink to={previous}>Previous</PrefetchLink>
                  </Button>
                  <Submit shortcut={ONBOARDING_SHORTCUTS.continue}>Next</Submit>
                </HStack>
              </CardFooter>
            </ValidatedForm>
          </OnboardingCard>
        </TimezonesProvider>
      </CurrenciesProvider>
    </CountriesProvider>
  );
}
