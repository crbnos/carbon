// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { CarbonEdition } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { TooltipProvider } from "@carbon/react";
import { getStripeCustomerByCompanyId } from "@carbon/stripe/stripe.server";
import { redirect } from "@carbon/utils/redirect";
import { Edition } from "@carbon/utils/types";
import type {
  LoaderFunctionArgs,
  ShouldRevalidateFunction
} from "react-router";
import { Outlet } from "react-router";
import { MeshGradientBackground } from "~/components/MeshGradientBackground";
import { onboardingSequence, path } from "~/utils/path";

export const shouldRevalidate: ShouldRevalidateFunction = () => true;

export async function loader({ request }: LoaderFunctionArgs) {
  const { companyId, userId, api } = await authorize(
    request,
    {},
    {
      // A user with no company role yet (self-signup, first admin) runs
      // onboarding: it acts on their own account.
      allowPortalAccounts: true
    }
  );

  const [company, stripeCustomer, locations] = await Promise.all([
    api.settings.getCompany({}),
    getStripeCustomerByCompanyId(companyId, userId),
    api.resources.getLocationsList({})
  ]);

  const pathname = new URL(request.url).pathname;

  if (company.data?.name && locations.data?.length) {
    if (CarbonEdition !== Edition.Cloud || stripeCustomer) {
      throw redirect(path.to.authenticatedRoot);
    }

    if (
      CarbonEdition === Edition.Cloud &&
      pathname !== path.to.onboarding.plan
    ) {
      throw redirect(path.to.onboarding.plan);
    }
  }

  // The plan step is Cloud-only.
  const onboardingSteps = onboardingSequence.filter((p) => {
    if (p === path.to.onboarding.plan) return CarbonEdition === Edition.Cloud;
    return true;
  });

  const pathIndex = onboardingSteps.findIndex((p) => p === pathname);

  const previousPath =
    pathIndex === 0 ? undefined : onboardingSteps[pathIndex - 1];

  const nextPath =
    pathIndex === onboardingSteps.length - 1
      ? path.to.authenticatedRoot
      : onboardingSteps[pathIndex + 1];

  return {
    currentIndex: pathIndex,
    onboardingSteps: onboardingSteps.length,
    previousPath,
    nextPath
  };
}

export default function OnboardingLayout() {
  return (
    <TooltipProvider>
      <div className="relative h-screen w-screen">
        <MeshGradientBackground />
        {/* The scroll container is the wrapper, not the centering flex — a step
            taller than the window would otherwise be clipped at both ends. */}
        <div className="absolute inset-0 z-10 overflow-y-auto">
          <div className="flex min-h-full w-full items-center justify-center p-4">
            <Outlet />
          </div>
        </div>
      </div>
    </TooltipProvider>
  );
}
