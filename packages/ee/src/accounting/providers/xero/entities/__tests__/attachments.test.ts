// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import { getXeroTokenScopes } from "../../provider";
import { getXeroAttachmentRefusal } from "../attachments";

function jwt(claims: Record<string, unknown>): string {
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "RS256" })}.${encode(claims)}.signature`;
}

describe("the file permission on a Xero connection", () => {
  it("reads the scopes a Xero token lists", () => {
    expect(
      getXeroTokenScopes(
        jwt({ scope: ["accounting.invoices", "accounting.attachments"] })
      )
    ).toEqual(["accounting.invoices", "accounting.attachments"]);
  });

  it("reads scopes written as one string", () => {
    expect(
      getXeroTokenScopes(jwt({ scope: "offline_access accounting.invoices" }))
    ).toEqual(["offline_access", "accounting.invoices"]);
  });

  it("cannot tell from a token that is not a JWT", () => {
    expect(getXeroTokenScopes("opaque-token")).toBeNull();
    expect(getXeroTokenScopes(undefined)).toBeNull();
    expect(getXeroTokenScopes(jwt({ sub: "user" }))).toBeNull();
  });
});

// Xero's replies as a UK organisation sent them (2026-12-18).
describe("a file Xero refuses", () => {
  it("is refused with Xero's own reason for a validation error", () => {
    expect(
      getXeroAttachmentRefusal({
        code: 400,
        data: {
          ErrorNumber: 10,
          Type: "ValidationException",
          Message: "A validation exception occurred",
          Elements: [
            {
              FileName: "page.html",
              ValidationErrors: [
                {
                  Message:
                    "The file couldn't be uploaded because it isn't a supported file type."
                }
              ]
            }
          ]
        }
      })
    ).toBe(
      "The file couldn't be uploaded because it isn't a supported file type."
    );
  });

  it("is refused as too large on 413", () => {
    expect(
      getXeroAttachmentRefusal({
        code: 413,
        data: { Title: "RequestEntityTooLarge", Status: 413 }
      })
    ).toBe("Xero refused it as too large");
  });

  it("is still refused when Xero gives no reason", () => {
    expect(getXeroAttachmentRefusal({ code: 400, data: "Bad request" })).toBe(
      "Xero refused the file without saying why"
    );
  });

  it("is not a refusal when the failure is not about the file", () => {
    expect(getXeroAttachmentRefusal({ code: 500, data: null })).toBeNull();
    expect(getXeroAttachmentRefusal({ code: 404, data: "" })).toBeNull();
  });
});
