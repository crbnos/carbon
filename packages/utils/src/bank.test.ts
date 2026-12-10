// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  bicMatchesCountry,
  getBankFieldConfig,
  isValidAbaRouting,
  isValidBsb,
  isValidCanadianRouting,
  isValidIban,
  isValidIfsc,
  isValidInAccountNumber,
  isValidSortCode,
  isValidSwiftBic,
  maskAccountNumber
} from "./bank";

describe("isValidIban", () => {
  it("ignores whitespace and case", () => {
    expect(isValidIban("gb82 west 1234 5698 7654 32")).toBe(true);
  });

  it("rejects a value whose check digits are wrong", () => {
    // Same as the valid GB example with one digit changed.
    expect(isValidIban("GB82WEST12345698765433")).toBe(false);
  });

  it("rejects structurally invalid values", () => {
    expect(isValidIban("")).toBe(false);
    expect(isValidIban("GB82")).toBe(false);
    expect(isValidIban("1234567890")).toBe(false);
    expect(isValidIban("GBXXWEST12345698765432")).toBe(false);
  });
});

describe("isValidAbaRouting", () => {
  it("accepts real routing numbers", () => {
    expect(isValidAbaRouting("011000015")).toBe(true); // FRB Boston
    expect(isValidAbaRouting("121000248")).toBe(true); // Wells Fargo
  });

  it("rejects a wrong checksum", () => {
    expect(isValidAbaRouting("011000016")).toBe(false);
  });

  it("rejects wrong lengths and non-digits", () => {
    expect(isValidAbaRouting("")).toBe(false);
    expect(isValidAbaRouting("01100001")).toBe(false);
    expect(isValidAbaRouting("0110000155")).toBe(false);
    expect(isValidAbaRouting("01100001X")).toBe(false);
  });
});

describe("isValidSwiftBic", () => {
  it("accepts 8 and 11 character codes", () => {
    expect(isValidSwiftBic("DEUTDEFF")).toBe(true);
    expect(isValidSwiftBic("DEUTDEFF500")).toBe(true);
    expect(isValidSwiftBic("deutdeff")).toBe(true);
  });
});

describe("maskAccountNumber", () => {
  it("fully masks values too short to partially reveal", () => {
    expect(maskAccountNumber("1234")).toBe("••••");
    expect(maskAccountNumber("12")).toBe("••••");
  });

  it("returns an empty string for missing values", () => {
    expect(maskAccountNumber(null)).toBe("");
    expect(maskAccountNumber(undefined)).toBe("");
    expect(maskAccountNumber("")).toBe("");
  });
});

describe("country-specific bank code validators", () => {
  it("validates UK sort codes, ignoring the conventional hyphens", () => {
    expect(isValidSortCode("12-34-56")).toBe(true);
    expect(isValidSortCode("123456")).toBe(true);
    expect(isValidSortCode("12345")).toBe(false);
    expect(isValidSortCode("12-34-5A")).toBe(false);
  });

  it("validates Australian BSBs", () => {
    expect(isValidBsb("082-039")).toBe(true);
    expect(isValidBsb("082039")).toBe(true);
    expect(isValidBsb("08203")).toBe(false);
  });

  it("validates Indian IFSC codes", () => {
    expect(isValidIfsc("HDFC0001234")).toBe(true);
    expect(isValidIfsc("hdfc0001234")).toBe(true);
    // Fifth character must be a literal zero.
    expect(isValidIfsc("HDFC1001234")).toBe(false);
    expect(isValidIfsc("HDF0001234")).toBe(false);
  });

  it("validates Canadian transit + institution numbers", () => {
    expect(isValidCanadianRouting("00012345")).toBe(true);
    expect(isValidCanadianRouting("0001-2345")).toBe(true);
    expect(isValidCanadianRouting("0001234")).toBe(false);
  });
});

describe("getBankFieldConfig", () => {
  it("gives SEPA countries an IBAN account and no bank code", () => {
    const config = getBankFieldConfig("DE");
    expect(config.accountLabel).toBe("iban");
    // The IBAN already carries the bank identifier.
    expect(config.bankCodeLabel).toBeNull();
    expect(config.validateAccount?.("DE89370400440532013000")).toBe(true);
  });

  it("is case-insensitive on the country code", () => {
    expect(getBankFieldConfig("gb").bankCodeLabel).toBe("sortCode");
  });

  it("falls back to a permissive default for unlisted or missing countries", () => {
    // An unlisted country must still be enterable — format checks only.
    for (const code of ["ZZ", "", null, undefined]) {
      const config = getBankFieldConfig(code);
      expect(config.accountLabel).toBe("accountNumber");
      expect(config.bankCodeLabel).toBe("bankCode");
      expect(config.validateAccount).toBeUndefined();
      expect(config.validateBankCode).toBeUndefined();
    }
  });
});

describe("real-world French bank account", () => {
  // The exact values from a supplier onboarding form: Crédit Agricole, EUR.
  const iban = "FR76 1820 6000 8465 1157 7476 437";

  it("masks the IBAN down to its last four digits", () => {
    expect(maskAccountNumber(iban)).toBe("••••6437");
  });
});

describe("country-specific account number validators", () => {
  it("allows letters in Indian account numbers but not punctuation", () => {
    // Some Indian banks genuinely issue alphanumeric account numbers.
    expect(isValidInAccountNumber("50100ABC12345")).toBe(true);
    expect(isValidInAccountNumber("5010!1234567")).toBe(false);
  });

  it("wires the validators into the country config", () => {
    expect(getBankFieldConfig("US").validateAccount?.("NOTANUMBER")).toBe(
      false
    );
    expect(getBankFieldConfig("GB").validateAccount?.("12345678")).toBe(true);
  });
});

describe("bicMatchesCountry", () => {
  it("accepts a BIC whose country matches the account", () => {
    expect(bicMatchesCountry("AGRIFRPP882", "FR")).toBe(true);
    expect(bicMatchesCountry("agrifrpp882", "fr")).toBe(true);
  });

  it("rejects a BIC from a different country", () => {
    // A German BIC on a French account — invisible to a format check.
    expect(bicMatchesCountry("DEUTDEFF", "FR")).toBe(false);
  });

  it("defers to the other validators when a value is absent or malformed", () => {
    expect(bicMatchesCountry(null, "FR")).toBe(true);
    expect(bicMatchesCountry("AGRIFRPP882", null)).toBe(true);
    expect(bicMatchesCountry("GARBAGE!", "FR")).toBe(true);
  });
});
