// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { accessVersion } from "@carbon/database/access-write";
import { isServiceError } from "@carbon/database/refusal";
import { describe, expect, it } from "vitest";
import {
  MOVED_OFF_TYPE_MESSAGE,
  refuseOtherType,
  refuseStaleVersion
} from "./access-write-guards.server";

/** The refusal a guard throws, as its category and message, or null when it lets the write on. */
function refusalOf(guard: () => void) {
  try {
    guard();
    return null;
  } catch (err) {
    if (!isServiceError(err)) throw err;
    return { category: err.category, message: err.message };
  }
}

// A reset decided for one role must not wipe a person who moved to another meanwhile.
describe("refuseOtherType", () => {
  it("lets a person still on the expected type through", () => {
    expect(
      refusalOf(() => refuseOtherType({ employeeTypeId: "et_1" }, "et_1"))
    ).toBeNull();
  });

  it("refuses a person who moved to another type", () => {
    expect(
      refusalOf(() => refuseOtherType({ employeeTypeId: "et_2" }, "et_1"))
    ).toEqual({ category: "conflict", message: MOVED_OFF_TYPE_MESSAGE });
  });

  it("refuses a person with no type", () => {
    expect(
      refusalOf(() => refuseOtherType({ employeeTypeId: null }, "et_1"))
    ).toEqual({ category: "conflict", message: MOVED_OFF_TYPE_MESSAGE });
  });

  it("checks nothing when no type is expected", () => {
    expect(
      refusalOf(() => refuseOtherType({ employeeTypeId: "et_2" }))
    ).toBeNull();
  });
});

describe("refuseStaleVersion", () => {
  const grants = [
    { module: "Sales" as const, page: null, level: "Edit" as const }
  ];
  const conflict = {
    category: "conflict",
    message: "Someone changed this since you opened it. Reload and try again."
  };

  it("lets a person's save through with the version of their grants and type", () => {
    expect(
      refusalOf(() =>
        refuseStaleVersion(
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
      refusalOf(() =>
        refuseStaleVersion(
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

  it("refuses a role's save after its rename", () => {
    expect(
      refusalOf(() =>
        refuseStaleVersion(
          grants,
          { name: "Buyers" },
          {
            subject: { employeeTypeId: "et_1" },
            expectedVersion: accessVersion(grants, "Sales")
          }
        )
      )
    ).toEqual(conflict);
  });
});
