// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  checkCredential,
  credentialFormFor,
  UnmappableCredentialFieldError
} from "./credential";
import type { PastedAuthDeclaration, PieceAuthValidation } from "./types";

const secretText = (
  validate?: (args: {
    auth: unknown;
    server: unknown;
  }) => Promise<PieceAuthValidation>
): PastedAuthDeclaration => ({
  type: "SECRET_TEXT",
  displayName: "API Token",
  description: "Your API token",
  required: true,
  validate
});

describe("credentialFormFor", () => {
  it("asks an API-key piece for one secret, labelled as the piece labels it", () => {
    expect(credentialFormFor("fake", secretText())).toEqual({
      form: {
        type: "SECRET_TEXT",
        fields: [
          {
            key: "secret_text",
            kind: "secret",
            label: "API Token",
            description: "Your API token",
            required: true
          }
        ]
      },
      optionValues: {}
    });
  });

  it("asks a username-and-password piece for both, the password as a secret", () => {
    const { form } = credentialFormFor("fake", {
      type: "BASIC_AUTH",
      username: { displayName: "Login" },
      password: { displayName: "Password" }
    });
    expect(form.fields).toEqual([
      { key: "username", kind: "text", label: "Login", required: true },
      { key: "password", kind: "secret", label: "Password", required: true }
    ]);
  });

  it("draws a custom form field by field, keeping each option's own value", () => {
    const { form, optionValues } = credentialFormFor("fake", {
      type: "CUSTOM_AUTH",
      props: {
        intro: { type: "MARKDOWN", description: "Find these in Settings." },
        shop: { type: "SHORT_TEXT", displayName: "Shop", required: true },
        token: { type: "SECRET_TEXT", displayName: "Token", required: true },
        region: {
          type: "STATIC_DROPDOWN",
          displayName: "Region",
          options: {
            options: [
              { label: "EU", value: 1 },
              { label: "US", value: 2 }
            ]
          }
        },
        sandbox: { type: "CHECKBOX", displayName: "Sandbox" }
      }
    });
    expect(form.fields).toEqual([
      { key: "intro", kind: "help", text: "Find these in Settings." },
      { key: "shop", kind: "text", label: "Shop", required: true },
      { key: "token", kind: "secret", label: "Token", required: true },
      {
        key: "region",
        kind: "select",
        label: "Region",
        required: false,
        options: [
          { label: "EU", value: "1" },
          { label: "US", value: "2" }
        ]
      },
      { key: "sandbox", kind: "checkbox", label: "Sandbox", required: false }
    ]);
    expect(optionValues).toEqual({ region: { "1": 1, "2": 2 } });
  });

  it("refuses a custom field a credential form cannot show", () => {
    expect(() =>
      credentialFormFor("fake", {
        type: "CUSTOM_AUTH",
        props: { file: { type: "FILE", displayName: "Key file" } }
      })
    ).toThrow(UnmappableCredentialFieldError);
  });
});

describe("checkCredential", () => {
  it("accepts any value when the piece declares no check", async () => {
    expect(await checkCredential(secretText(), "k")).toEqual({ ok: true });
  });

  it("hands validate the raw value and accepts what it accepts", async () => {
    let received: unknown;
    const auth = secretText(async ({ auth }) => {
      received = auth;
      return { valid: true };
    });
    expect(await checkCredential(auth, "shippo_test_1")).toEqual({ ok: true });
    expect(received).toBe("shippo_test_1");
  });

  it("refuses what validate refuses, keeping its words for the log", async () => {
    const auth = secretText(async () => ({
      valid: false,
      error: "Invalid API token"
    }));
    expect(await checkCredential(auth, "k")).toEqual({
      ok: false,
      detail: "Invalid API token"
    });
  });

  it("refuses when validate throws, even before it returns a promise", async () => {
    const auth = secretText(() => {
      throw new Error("boom");
    });
    expect(await checkCredential(auth, "k")).toEqual({
      ok: false,
      detail: "boom"
    });
  });

  it("refuses when validate reads the host server, which Carbon has not got", async () => {
    const auth = secretText(async ({ server }) => {
      void (server as { apiUrl: string }).apiUrl;
      return { valid: true };
    });
    expect((await checkCredential(auth, "k")).ok).toBe(false);
  });

  it("refuses when validate does not answer in time", async () => {
    const auth = secretText(() => new Promise(() => undefined));
    expect(await checkCredential(auth, "k", 20)).toEqual({
      ok: false,
      detail: "No answer in 20 ms."
    });
  });
});
