// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { accessVersion } from "@carbon/database/access-write";
import type { ServiceError } from "@carbon/errors";
import { describe, expect, it } from "vitest";
import {
  MOVED_OFF_TYPE_MESSAGE,
  otherTypeRefusal,
  staleVersionRefusal
} from "./access-write-guards.server";

/** A guard's refusal as its category and message, or null when it lets the write on. */
const refusalOf = (refused: ServiceError | null) =>
  refused && { category: refused.category, message: refused.message };

// A reset decided for one role must not wipe a person who moved to another meanwhile.
describe("otherTypeRefusal", () => {
  it("lets a person still on the expected type through", () => {
    expect(
      refusalOf(otherTypeRefusal({ employeeTypeId: "et_1" }, "et_1"))
    ).toBeNull();
  });

  it("refuses a person who moved to another type", () => {
    expect(
      refusalOf(otherTypeRefusal({ employeeTypeId: "et_2" }, "et_1"))
    ).toEqual({ category: "conflict", message: MOVED_OFF_TYPE_MESSAGE });
  });
});

describe("staleVersionRefusal", () => {
  const grants = [
    { module: "Sales" as const, page: null, level: "Edit" as const }
  ];
  const conflict = {
    category: "conflict",
    message: "Someone changed this since you opened it. Reload and try again."
  };

  it("lets a person's save through with the version of their grants and type", () => {
    expect(
      refusalOf(
        staleVersionRefusal(
          grants,
          { employeeTypeId: "et_1" },
          {
            subject: { userId: "usr_1" },
            expectedVersion: accessVersion(grants, "et_1")
          }
        )
      )
    ).toBeNull();
  });

  it("refuses a person's save after their type changed", () => {
    expect(
      refusalOf(
        staleVersionRefusal(
          grants,
          { employeeTypeId: "et_2" },
          {
            subject: { userId: "usr_1" },
            expectedVersion: accessVersion(grants, "et_1")
          }
        )
      )
    ).toEqual(conflict);
  });
});
