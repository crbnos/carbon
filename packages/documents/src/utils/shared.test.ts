// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import type { ResolvedSection, SectionConfig } from "../template";
import { getRegistrationFooter, resolveRegistrationLine } from "./shared";

const FOOTER_ID = "system-footer";

const footer = (config: SectionConfig): Record<string, ResolvedSection> => ({
  [FOOTER_ID]: {
    id: FOOTER_ID,
    name: "Default Footer",
    placement: "footer",
    content: { type: "doc", content: [] },
    config
  }
});

const VARS = {
  "company.taxId": "12-3456789",
  "company.registrationNumber": "09876543",
  "company.vatNumber": "GB123456789"
};

const company = { name: "Acme Ltd", countryCode: "GB" };

const resolve = (
  sections: Record<string, ResolvedSection>,
  vars: Record<string, string>,
  footerSectionId: string | null = FOOTER_ID,
  settings = { showRegistrationLine: true }
) =>
  resolveRegistrationLine({
    company,
    footerSectionId,
    sections,
    settings,
    vars
  });

describe("getRegistrationFooter", () => {
  it("drops the suffix when the number resolves empty", () => {
    expect(getRegistrationFooter("Acme Ltd", "GB", "")).toBe(
      "Acme Ltd is registered in United Kingdom"
    );
  });

  it("renders nothing without a company name", () => {
    expect(getRegistrationFooter(null, "GB", "09876543")).toBeUndefined();
  });
});

describe("resolveRegistrationLine", () => {
  it("interpolates a configured value's merge fields", () => {
    expect(
      resolve(
        footer({
          showRegistrationLine: true,
          registrationNumber: "VAT {company.vatNumber}"
        }),
        VARS
      ).label
    ).toBe(
      "Acme Ltd is registered in United Kingdom, Company Registration Number VAT GB123456789"
    );
  });

  it("falls back to the per-template setting without a footer config", () => {
    expect(resolve({}, VARS, null, { showRegistrationLine: false }).show).toBe(
      false
    );
    expect(resolve({}, VARS, null, { showRegistrationLine: true }).show).toBe(
      true
    );
  });
});
