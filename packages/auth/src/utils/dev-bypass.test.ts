// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { allowsBypassSignIn, isDevBypassEmail } from "./dev-bypass";

describe("isDevBypassEmail", () => {
  const bypass = "test@carbon.ms";

  it("accepts the bypass email, in any case", () => {
    expect(isDevBypassEmail("test@carbon.ms", bypass)).toBe(true);
    expect(isDevBypassEmail(" Test@Carbon.MS ", bypass)).toBe(true);
  });

  it("accepts a plus-addressed alias of it", () => {
    expect(isDevBypassEmail("test+admin2@carbon.ms", bypass)).toBe(true);
  });

  it("refuses another local part that only starts the same", () => {
    expect(isDevBypassEmail("tester@carbon.ms", bypass)).toBe(false);
    expect(isDevBypassEmail("test.admin@carbon.ms", bypass)).toBe(false);
  });

  it("refuses the same local part at another domain", () => {
    expect(isDevBypassEmail("test+admin2@example.com", bypass)).toBe(false);
    expect(isDevBypassEmail("test@carbon.ms.example.com", bypass)).toBe(false);
  });

  it("refuses everything when no bypass email is set", () => {
    expect(isDevBypassEmail("test@carbon.ms", undefined)).toBe(false);
    expect(isDevBypassEmail("test@carbon.ms", "")).toBe(false);
  });

  it("refuses malformed emails", () => {
    expect(isDevBypassEmail("@carbon.ms", bypass)).toBe(false);
    expect(isDevBypassEmail("test@", bypass)).toBe(false);
    expect(isDevBypassEmail("test+admin2@carbon.ms", "not-an-email")).toBe(
      false
    );
  });
});

describe("allowsBypassSignIn", () => {
  const underTest = {
    isLocalDev: false,
    isVercel: false,
    testSignIn: "1",
    urls: [
      "http://127.0.0.1:4100",
      "http://127.0.0.1:4101",
      "http://localhost:54321"
    ]
  };

  it("allows a dev server", () => {
    expect(
      allowsBypassSignIn({
        isLocalDev: true,
        isVercel: false,
        testSignIn: undefined,
        urls: ["https://erp.main.dev"]
      })
    ).toBe(true);
  });

  it("allows a production build under test on this machine", () => {
    expect(allowsBypassSignIn(underTest)).toBe(true);
  });

  it.each([undefined, "", "0", "true"])(
    "refuses a production build whose CARBON_TEST_SIGN_IN is %j",
    (testSignIn) => {
      expect(allowsBypassSignIn({ ...underTest, testSignIn })).toBe(false);
    }
  );

  it("refuses on Vercel", () => {
    expect(allowsBypassSignIn({ ...underTest, isVercel: true })).toBe(false);
  });

  it.each([
    "https://app.carbon.ms",
    "http://127.0.0.1.example.com",
    "http://localhost.example.com",
    "http://10.0.0.5:3000",
    "127.0.0.1:3000",
    "not a url",
    undefined
  ])("refuses when one address is %j", (url) => {
    for (const at of underTest.urls.keys()) {
      const urls: (string | undefined)[] = [...underTest.urls];
      urls[at] = url;
      expect(allowsBypassSignIn({ ...underTest, urls })).toBe(false);
    }
  });

  it("refuses when no address is known", () => {
    expect(allowsBypassSignIn({ ...underTest, urls: [] })).toBe(false);
  });
});
