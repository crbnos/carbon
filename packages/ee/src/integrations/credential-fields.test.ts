// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import {
  type CredentialForm,
  credentialSchema,
  credentialValue
} from "./credential-fields";

const apiKey: CredentialForm = {
  type: "SECRET_TEXT",
  fields: [
    { key: "secret_text", kind: "secret", label: "API Token", required: true }
  ]
};

const custom: CredentialForm = {
  type: "CUSTOM_AUTH",
  fields: [
    { key: "intro", kind: "help", text: "Find these in Settings." },
    { key: "shop", kind: "text", label: "Shop", required: true },
    { key: "note", kind: "text", label: "Note", required: false },
    { key: "port", kind: "number", label: "Port", required: false },
    { key: "sandbox", kind: "checkbox", label: "Sandbox", required: false },
    {
      key: "region",
      kind: "select",
      label: "Region",
      required: true,
      options: [{ label: "EU", value: "1" }]
    },
    {
      key: "scopes",
      kind: "multiselect",
      label: "Scopes",
      required: false,
      options: [
        { label: "Read", value: "r" },
        { label: "Write", value: "w" }
      ]
    }
  ]
};

const parse = (form: CredentialForm, values: Record<string, unknown>) =>
  credentialSchema(form).safeParse(values);

describe("credentialSchema", () => {
  it("refuses an API key left blank", () => {
    expect(parse(apiKey, { credential_secret_text: "  " }).success).toBe(false);
    expect(parse(apiKey, {}).success).toBe(false);
  });

  it("refuses a number field holding text", () => {
    expect(
      parse(custom, {
        credential_shop: "acme",
        credential_region: "1",
        credential_port: "eighty"
      }).success
    ).toBe(false);
  });
});

describe("credentialValue", () => {
  it("is the trimmed key itself for an API-key piece", () => {
    const parsed = parse(apiKey, { credential_secret_text: " shippo_test_1 " });
    expect(parsed.success && credentialValue(apiKey, parsed.data)).toBe(
      "shippo_test_1"
    );
  });

  it("builds a custom form's props: typed, option values mapped back, blanks left out", () => {
    const parsed = parse(custom, {
      credential_shop: "acme",
      credential_note: "",
      credential_port: "8080",
      credential_sandbox: "on",
      credential_region: "1",
      credential_scopes: ["r", "w"]
    });
    if (!parsed.success) throw parsed.error;
    expect(
      credentialValue(custom, parsed.data, {
        region: { "1": 1 },
        scopes: { r: "read", w: "write" }
      })
    ).toEqual({
      shop: "acme",
      port: 8080,
      sandbox: true,
      region: 1,
      scopes: ["read", "write"]
    });
  });

  it("reads an unticked box as false and an absent multi-select as none", () => {
    const parsed = parse(custom, {
      credential_shop: "acme",
      credential_region: "1"
    });
    if (!parsed.success) throw parsed.error;
    expect(credentialValue(custom, parsed.data)).toEqual({
      shop: "acme",
      sandbox: false,
      region: "1",
      scopes: []
    });
  });
});
