// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import { pickEmployeeType, planGroupMappingSave } from "./mapping";

describe("pickEmployeeType", () => {
  it("picks the mapped group with the lowest priority", () => {
    expect(
      pickEmployeeType(
        [
          { employeeTypeId: "buyer", priority: 20, displayName: "Buyers" },
          { employeeTypeId: "admin", priority: 1, displayName: "Admins" }
        ],
        "default"
      )
    ).toBe("admin");
  });

  it("breaks a priority tie by group name", () => {
    expect(
      pickEmployeeType(
        [
          { employeeTypeId: "z", priority: 5, displayName: "Zeta" },
          { employeeTypeId: "a", priority: 5, displayName: "Alpha" }
        ],
        "default"
      )
    ).toBe("a");
  });

  it("ignores unmapped groups", () => {
    expect(
      pickEmployeeType(
        [
          { employeeTypeId: null, priority: 0, displayName: "Everyone" },
          { employeeTypeId: "buyer", priority: 50, displayName: "Buyers" }
        ],
        "default"
      )
    ).toBe("buyer");
  });

  it("gives the default type to a person in no mapped group", () => {
    expect(pickEmployeeType([], "default")).toBe("default");
    expect(
      pickEmployeeType(
        [{ employeeTypeId: null, priority: 0, displayName: "Everyone" }],
        "default"
      )
    ).toBe("default");
  });
});

describe("planGroupMappingSave", () => {
  const group = (
    id: string,
    employeeTypeId: string | null,
    priority: number
  ) => ({ id, employeeTypeId, priority });

  it("numbers mapped groups in list order and writes only what changed", () => {
    expect(
      planGroupMappingSave(
        [
          group("a", "admin", 10),
          group("b", "buyer", 20),
          group("c", null, 100)
        ],
        [
          { groupId: "b", employeeTypeId: "buyer" },
          { groupId: "a", employeeTypeId: "admin" },
          { groupId: "c", employeeTypeId: null }
        ]
      )
    ).toEqual({
      unknownGroupIds: [],
      updates: [
        { id: "b", employeeTypeId: "buyer", priority: 10 },
        { id: "a", employeeTypeId: "admin", priority: 20 }
      ],
      removedGroupIds: []
    });
  });

  it("reports an unmapped group and keeps its priority", () => {
    expect(
      planGroupMappingSave(
        [group("a", "admin", 10), group("b", "buyer", 20)],
        [
          { groupId: "b", employeeTypeId: "buyer" },
          { groupId: "a", employeeTypeId: null }
        ]
      )
    ).toEqual({
      unknownGroupIds: [],
      updates: [
        { id: "b", employeeTypeId: "buyer", priority: 10 },
        { id: "a", employeeTypeId: null, priority: 10 }
      ],
      removedGroupIds: ["a"]
    });
  });

  it("reports a group the company does not have", () => {
    expect(
      planGroupMappingSave(
        [group("a", null, 100)],
        [{ groupId: "x", employeeTypeId: "admin" }]
      ).unknownGroupIds
    ).toEqual(["x"]);
  });
});
