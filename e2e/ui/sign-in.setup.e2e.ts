// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expect, test } from "@carbon/testing/helpers";

/** A call to the instance's auth API, with the service role key. */
async function auth<T>(path: string, body: object): Promise<T> {
  const key = process.env.CARBON_TEST_SERVICE_ROLE_KEY ?? "";
  const response = await fetch(
    `${process.env.CARBON_TEST_API_URL}/auth/v1/${path}`,
    {
      method: "POST",
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(body)
    }
  );
  if (!response.ok) {
    throw new Error(
      `auth ${path}: ${response.status} ${await response.text()}`
    );
  }
  return (await response.json()) as T;
}

// A production server has no sign-in shortcut, and the login form emails its
// code, which the auth service sends only so often. So the run asks the auth
// API for a one-time code (no email is sent), exchanges it, and hands the
// session to the app's own callback: what the login page posts once a code
// is accepted.
test.setup(
  "sign in",
  { sessions: ["user"] },
  async ({ app, browser, session }) => {
    const email = process.env.CARBON_TEST_EMAIL ?? "";
    const { email_otp: token } = await auth<{ email_otp: string }>(
      "admin/generate_link",
      { type: "magiclink", email }
    );
    const signedIn = await auth<{
      refresh_token: string;
      user: { id: string };
    }>("verify", { type: "magiclink", email, token });

    await app.open("/login");
    await browser.evaluate(
      (fields) => {
        const form = document.createElement("form");
        form.method = "post";
        form.action = "/callback";
        for (const [name, value] of Object.entries(fields)) {
          const input = document.createElement("input");
          input.type = "hidden";
          input.name = name;
          input.value = value;
          form.append(input);
        }
        document.body.append(form);
        form.submit();
        return null;
      },
      { refreshToken: signedIn.refresh_token, userId: signedIn.user.id }
    );
    await expect
      .poll(() => browser.evaluate(() => location.pathname), {
        message: "the app did not sign the user in",
        timeout: 30_000
      })
      .toMatch(/^\/x(\/|$)/);
    await session.save("user");
  }
);
