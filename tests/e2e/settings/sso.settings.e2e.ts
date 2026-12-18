// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expect, unique } from "@carbon/testing/helpers";
import { idpMetadata } from "../records/settings/sso-connection.ee.ts";
import { test } from "../test.ts";

test.describe("settings.sso", () => {
  // Single sign-on is the company's, so this runs alone
  // (`*.settings.e2e.ts`) and leaves it off. One company has one connection,
  // so the steps run in order: connect, claim domains, give them up,
  // disconnect.
  test("a company connects an identity provider, claims only a domain it can own, and disconnects", async ({
    carbon,
    page,
    ui
  }) => {
    await expect(carbon.ssoConnection.create({})).rejects.toThrow(
      /Provide either a metadata URL or metadata XML \(exactly one\)/
    );
    await expect(
      carbon.ssoConnection.create({ metadataUrl: "not a url" })
    ).rejects.toThrow(/Must be a valid URL/);
    const entityId = `https://${unique("idp").replace(" ", "-").toLowerCase()}.example`;
    await expect(
      carbon.ssoConnection.create({
        metadataUrl: `${entityId}/metadata`,
        metadataXml: idpMetadata(entityId)
      })
    ).rejects.toThrow(/exactly one/);

    const connection = await carbon.ssoConnection.create({
      metadataXml: idpMetadata(entityId)
    });
    try {
      await ui.sees("Email Domains");

      await expect(connection.addDomain("gmail.com")).rejects.toThrow(
        /Public email providers cannot be registered/
      );
      await expect(connection.addDomain("not a domain")).rejects.toThrow(
        /Must be a valid hostname/
      );
      const domain = `${unique("sso").replace(" ", "-").toLowerCase()}.example`;
      await connection.addDomain(domain);
      await ui.sees(domain, "Pending");

      // No one published the proof, so the claim stays a claim.
      await connection.verifyDomain();
      await ui.sees(domain, "Pending");

      await connection.removeDomain();
      await expect(page.getByText(domain)).toHaveCount(0);

      await connection.deactivate();
      await expect(page.getByText("Email Domains")).toHaveCount(0);
    } finally {
      // The company without single sign-on, as it was.
      await page.goto("/x/settings/security");
      await ui.idle();
      if ((await page.getByText("Email Domains").count()) > 0)
        await connection.deactivate();
    }
  });
});
