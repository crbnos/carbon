// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import {
  form,
  type Made,
  type RecordContext,
  TestRecord,
  type TestFormInput
} from "@carbon/testing/helpers";
import type {
  ssoConnectionValidator,
  ssoDomainValidator
} from "~/modules/settings/settings.models";

const connection =
  form<TestFormInput<typeof ssoConnectionValidator>>("sso.connection");
const newDomain = form<TestFormInput<typeof ssoDomainValidator>>("sso.domain");

/** A self-signed certificate of an identity provider nobody runs. */
const IDP_CERTIFICATE =
  "MIIDDzCCAfegAwIBAgIUNIZpBXBOa5BEBe06RebTaTrBYgwwDQYJKoZIhvcNAQELBQAwFjEUMBIG" +
  "A1UEAwwLaWRwLmV4YW1wbGUwIBcNMjYxMjAzMTM1ODE5WhgPMjEyNjExMDkxMzU4MTlaMBYxFDAS" +
  "BgNVBAMMC2lkcC5leGFtcGxlMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAk1qrGN2w" +
  "h7UVv35o3QnGgBq0/xM8iIjO9DGu2LE3WBf5BT9JJN/YnuAq4i+ljC47klhsI2AaoqEhwz7k+qDx" +
  "3su+S2vBt+zS+K+Ied7Vg65sYz/FThlTM/XnADwImKZdUAPevFwGD3zW9cxA/GN9qeBWd7OOCnTb" +
  "WfSCmS1KoiO3nmiXcAjvMtUosX3I04JKaihObCD75p49Gj/ubeGtr/aSlqk5Wd1y/UNacetjaDvQ" +
  "vgYC660Y4c0bsHLfYhQ0yXGmIRWY31Fj/Ti4S6BBIqGl2Mngq9EZ4aRKJt39vyouPSvkBXu6D1zU" +
  "aSQ/A9mkOPT/WnuHqxK/ZImNR1/C9wIDAQABo1MwUTAdBgNVHQ4EFgQUPr90BZMAJlodZ/q2S0cH" +
  "bm/epRkwHwYDVR0jBBgwFoAUPr90BZMAJlodZ/q2S0cHbm/epRkwDwYDVR0TAQH/BAUwAwEB/zAN" +
  "BgkqhkiG9w0BAQsFAAOCAQEAHtJBnQtsAOTcvrK6rpw1RxxVGDiyXgDZJE21LdnSvsqy2IfFAuef" +
  "W07etcEl4sHDpM1W3+cDbjiUG9RK7PpFf9Wh2HluH3zmSdwrX3lK6Fh6c+pacoy/VkyYcEvRA+Dl" +
  "tULsja5gpYGShyl6w4jjfS+FlHaZo7jN1Q3ja/BC3S7TEerCob0uHNiTGJDNFBsmXATd1OOwOuvE" +
  "eCqcAB2pV5kpKgs1rta65l4s3oszqYFo2VeADBOlWjhw6eduHpTkbNzB74yyDWrLI+UAlE8IXIRP" +
  "ZKsKq7MGsk2Z0BFgtJSvaLJqlzWcs/VUEfcIYrw4n+QT/5kTIrTKrdMvW10EHg==";

/** The metadata an identity provider gives a company to paste: what the
 *  auth service needs to trust its sign-ins. */
export const idpMetadata = (entityId: string) =>
  `<?xml version="1.0"?>
<md:EntityDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata" entityID="${entityId}">
  <md:IDPSSODescriptor WantAuthnRequestsSigned="false" protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol">
    <md:KeyDescriptor use="signing">
      <ds:KeyInfo xmlns:ds="http://www.w3.org/2000/09/xmldsig#">
        <ds:X509Data><ds:X509Certificate>${IDP_CERTIFICATE}</ds:X509Certificate></ds:X509Data>
      </ds:KeyInfo>
    </md:KeyDescriptor>
    <md:NameIDFormat>urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress</md:NameIDFormat>
    <md:SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect" Location="${entityId}/sso"/>
  </md:IDPSSODescriptor>
</md:EntityDescriptor>`;

/** Connects the company to an identity provider by its metadata. */
async function create(
  { app, ui }: RecordContext,
  input: TestFormInput<typeof ssoConnectionValidator>
) {
  await app.goto("/x/settings/security");
  const entered = await ui.save(connection, input);
  return { entered };
}

/** The company's SAML single sign-on, on Settings › Security. */
export class SsoConnection extends TestRecord<Made<typeof create>> {
  static readonly recordName = "ssoConnection";
  static readonly create = create;

  /** Claims an email domain for it; the claim waits for its DNS proof. */
  async addDomain(domain: string) {
    await this.app.goto("/x/settings/security");
    await this.ui.save(newDomain, { domain });
  }

  /** Asks for the proof of its one domain claim. */
  async verifyDomain() {
    await this.app.goto("/x/settings/security");
    await this.ui.press("Verify", { saves: true });
  }

  /** Takes its one domain off it, after saying yes to the warning. */
  async removeDomain() {
    await this.app.goto("/x/settings/security");
    await this.ui.press("Remove");
    await this.ui.press("Remove", { saves: true });
  }

  /** Turns single sign-on off for the company. */
  async deactivate() {
    await this.app.goto("/x/settings/security");
    await this.ui.press("Deactivate");
    await this.ui.press("Deactivate", { saves: true });
  }
}
