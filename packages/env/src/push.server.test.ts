// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { deriveVapidDetails } from "./push.server";

const APP_URL = "https://erp.example.com";

describe("deriveVapidDetails", () => {
  // Every browser subscription is bound to this public key. If this test
  // fails, every deployment's key changed and every subscription broke — undo
  // the change to the derivation instead of updating the expected values.
  // (Cross-checked with `openssl kdf … HKDF` and `openssl ec -pubout`.)
  it("derives the known pair for a fixed secret", () => {
    expect(deriveVapidDetails("carbon-known-answer", APP_URL)).toEqual({
      privateKey: "TzaowWiJUkggIblM6_nQG-FFOwKUK0DEMwADabYUJ8k",
      publicKey:
        "BOGuTBaDZtTjy6SHEsFlQYjwb-patTPU0SQrjskAyv52s5tTtSr30p_VxbsM0_WwuMF3qXQTwduI99Alk3WYEmM",
      subject: APP_URL
    });
  });

  it("uses an https app URL as the subject, else a mailto:", () => {
    expect(deriveVapidDetails("s", APP_URL).subject).toBe(APP_URL);
    expect(deriveVapidDetails("s", "http://localhost:3000").subject).toMatch(
      /^mailto:/
    );
  });
});
