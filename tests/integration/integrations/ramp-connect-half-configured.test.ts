// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment-options {"RAMP_CLIENT_ID":"client","RAMP_CLIENT_SECRET":""}

// A deployment that set its Ramp app's client id but not its secret.
import { Ramp } from "@carbon/ee";
import { callRoute } from "@tests/helpers/route";
import { employeeSession } from "@tests/helpers/session";
import { expect, test } from "@tests/helpers/test";
import { action as connectAction } from "~/routes/api+/integrations.$id.connect";

// Consent would succeed and the code exchange could not: the app is not
// offered, and a connect through it is refused before anyone leaves Carbon.
test("offers no deployment app without its secret", async ({ company }) => {
  expect(Ramp.oauth.clientId).toBe("");

  const session = await employeeSession(company, [
    { module: "Settings", page: "settings.integrations", level: "Edit" }
  ]);
  const response = (await callRoute(
    connectAction,
    new Request("http://localhost/api/integrations/ramp/connect", {
      method: "POST",
      headers: { Cookie: session.headers.Cookie },
      body: new URLSearchParams({
        mode: "provider",
        environment: "production",
        app: "carbon"
      })
    }),
    { params: { id: "ramp" } }
  )) as Response;

  expect(
    new URL(response.headers.get("Location")!).searchParams.get("error")
  ).toBe("invalid-app");
});
