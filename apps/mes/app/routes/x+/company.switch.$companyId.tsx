// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { error, getCompanies } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { setCompanyId } from "@carbon/auth/company.server";
import {
  destroyAuthSession,
  flash,
  updateCompanySession
} from "@carbon/auth/session.server";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs } from "react-router";
import { getLocation, setLocation } from "#/services/location.server";
import { path, requestReferrer } from "#/utils/path";

export async function action({ request, params }: ActionFunctionArgs) {
  const { client, userId, consoleMode } = await authorize(
    request,
    {},
    {
      // Switching away from a portal company must work: a user can be an
      // employee of one company and a customer or supplier of another.
      allowPortalAccounts: true
    }
  );
  // A terminal stays in its company: `client` here is the pinned operator's,
  // and the shell offers no switch in console mode. Not a thrown 403, which
  // would replace the whole shell with the error page.
  if (consoleMode) {
    throw redirect(
      requestReferrer(request) ?? path.to.authenticatedRoot,
      await flash(
        request,
        error(null, "Leave console mode before you switch company.")
      )
    );
  }
  const companies = await getCompanies(client, userId);

  if (companies.error) {
    throw redirect(
      requestReferrer(request) ?? path.to.authenticatedRoot,
      await flash(request, error(companies.error, "Failed to get companies"))
    );
  }

  const companyId = params.companyId;
  const matchedCompany = companies.data?.find(
    (company) => company.id === companyId
  );
  if (!matchedCompany) {
    throw redirect(
      requestReferrer(request) ?? path.to.authenticatedRoot,
      await flash(request, error(null, "Company not found"))
    );
  }

  if (!companyId) {
    await destroyAuthSession(request);
  }

  const sessionCookie = await updateCompanySession(
    request,
    companyId!,
    matchedCompany.companyGroupId ?? ""
  );
  const companyIdCookie = setCompanyId(companyId!);
  const storedLocations = await getLocation(request, client, {
    userId,
    companyId: companyId!
  });

  if (storedLocations.updated) {
    const locationCookie = await setLocation(
      companyId!,
      storedLocations.location
    );

    throw redirect(path.to.authenticatedRoot, {
      headers: [
        ["Set-Cookie", sessionCookie],
        ["Set-Cookie", companyIdCookie],
        ["Set-Cookie", locationCookie]
      ]
    });
  }

  throw redirect(path.to.authenticatedRoot, {
    headers: [
      ["Set-Cookie", sessionCookie],
      ["Set-Cookie", companyIdCookie]
    ]
  });
}
