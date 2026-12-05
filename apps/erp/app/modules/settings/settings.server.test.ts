// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expectRefusal } from "@carbon/testing/result";
import { apiKey, employee, testContext } from "@tests/helpers/test-context";
import { describe, expect, it } from "vitest";
import {
  setRecordCustomFields,
  updateCustomField,
  updateInventorySettings,
  updatePeopleSettings,
  updatePurchasingSettings
} from "~/modules/settings/settings.server";
import { consolePinUserId } from "~/modules/settings/settings.service";

// No handle is reachable: each refusal comes before anything is read or written.
describe("a settings operation", () => {
  it("refuses a call that sends nothing to change", async () => {
    const result = await updateInventorySettings(
      testContext({ actor: employee({ settings: "all" }) }),
      {}
    );
    expect(expectRefusal(result).category).toBe("validation");
  });

  it.each([
    ["without a settings permission", {}],
    ["with another settings page only", { "settings.inventory": "all" }]
  ] as const)("is refused %s", async (_case, held) => {
    const result = await updatePurchasingSettings(
      testContext({ actor: employee(held) }),
      { requireSupplierContactEmail: true }
    );
    expect(expectRefusal(result).category).toBe("forbidden");
  });

  // Row-level security updates a custom field only with Edit on Custom Fields.
  it("refuses a custom field change to a user with Create on Custom Fields alone", async () => {
    const result = await updateCustomField(
      testContext({ actor: employee({ settings: ["view", "create"] }) }),
      { id: "field-1", name: "Hue" }
    );
    expect(expectRefusal(result).category).toBe("forbidden");
  });

  it("refuses custom fields of more than 100 records in one call", async () => {
    const result = await setRecordCustomFields(
      testContext({ actor: { type: "system", onBehalfOf: "user-1" } }),
      {
        table: "part",
        ids: Array.from({ length: 101 }, (_, i) => `P-${i}`),
        customFields: { color: "Red" }
      }
    );
    expect(expectRefusal(result).category).toBe("validation");
  });
});

describe("people settings", () => {
  it("answers a company without the plan with an entitlement error", async () => {
    const result = await updatePeopleSettings(
      testContext({ actor: employee({ settings: "all" }) }),
      { consoleEnabled: true }
    );
    expect(expectRefusal(result).category).toBe("entitlement");
  });

  it("generates a console PIN for a person only, never for an API key", () => {
    expect(consolePinUserId(employee({ settings: "all" }))).toBe("user-1");
    // Whoever holds the key may not be its creator.
    expect(consolePinUserId(apiKey({ settings: "all" }))).toBeUndefined();
    expect(
      consolePinUserId({ type: "system", onBehalfOf: "user-1" })
    ).toBeUndefined();
  });
});
