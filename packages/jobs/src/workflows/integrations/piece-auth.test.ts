// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { pieceAuthValue } from "./piece-auth";

// The shapes are the framework's connection values (`@activepieces/shared`
// app-connection.ts); a piece reads exactly these fields.
describe("pieceAuthValue", () => {
  it("keeps the OAuth value exactly as the three OAuth pieces read it", () => {
    expect(pieceAuthValue("OAUTH2", "at-1")).toEqual({ access_token: "at-1" });
  });

  it("hands an API-key piece its key as secret_text", () => {
    expect(pieceAuthValue("SECRET_TEXT", "shippo_test_1")).toEqual({
      type: "SECRET_TEXT",
      secret_text: "shippo_test_1"
    });
  });

  it("hands a username-and-password piece both fields", () => {
    expect(
      pieceAuthValue("BASIC_AUTH", { username: "ops", password: "pw" })
    ).toEqual({ type: "BASIC_AUTH", username: "ops", password: "pw" });
  });

  it("hands a custom-form piece its fields under props", () => {
    expect(
      pieceAuthValue("CUSTOM_AUTH", { shop: "acme", token: "t-1" })
    ).toEqual({ type: "CUSTOM_AUTH", props: { shop: "acme", token: "t-1" } });
  });

  it.each([
    ["OAUTH2", { accessToken: "at-1" }],
    ["SECRET_TEXT", { credential: "k" }],
    ["BASIC_AUTH", { username: "ops" }],
    ["BASIC_AUTH", "ops:pw"],
    ["CUSTOM_AUTH", "k"],
    ["CUSTOM_AUTH", ["k"]]
  ] as const)(
    "refuses a %s credential stored in another shape (%j)",
    (type, stored) => {
      expect(() => pieceAuthValue(type, stored)).toThrow();
    }
  );
});
