// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createServiceContext } from "@carbon/api/service-fn.server";
import {
  claimsFor,
  type ExpandedClaims,
  type Grant,
  type Level,
  levelOf,
  MODULES,
  PAGES
} from "@carbon/database/access";
import { pageClaims } from "@tests/helpers/page-claims";
import { describe, expect, it } from "vitest";

import { expectOk, expectRefusal } from "@carbon/testing/result";
import { nonOperatorPinResetPermission } from "./users.models";
import {
  certifyItarEntity,
  deactivateUsers,
  inviteCustomerContact,
  inviteEmployee,
  inviteSupplierContact,
  updateGroup
} from "./users.server";
import {
  type CompanyTie,
  canReAddDeactivatedEmployee,
  companyUsersRefusal,
  pinResetRefusal,
  reinviteRevocations,
  revocableInvites
} from "./users.service";

const COMPANY = "cmp_1";

describe("canReAddDeactivatedEmployee", () => {
  const level = (actions: Partial<Record<"create" | "update", string[]>>) => ({
    view: [],
    create: [],
    update: [],
    delete: [],
    ...actions
  });
  const accountsEdit = { "users.accounts": level({ update: [COMPANY] }) };
  const employeesCreate = { "people.employees": level({ create: [COMPANY] }) };

  it("allows an inviter with Edit on Accounts and Create on Employees", () => {
    expect(
      canReAddDeactivatedEmployee(
        { ...accountsEdit, ...employeesCreate },
        COMPANY
      )
    ).toBe(true);
  });

  it.each([
    ["Edit on Accounts alone", accountsEdit],
    ["Create on Employees alone", employeesCreate],
    [
      "Create, not Edit, on Accounts",
      { "users.accounts": level({ create: [COMPANY] }), ...employeesCreate }
    ],
    [
      "both, for another company",
      {
        "users.accounts": level({ update: ["cmp_2"] }),
        "people.employees": level({ create: ["cmp_2"] })
      }
    ],
    [
      "Edit on every other Users page",
      {
        "users.operators": level({ update: [COMPANY] }),
        "users.groups": level({ update: [COMPANY] }),
        "users.employeeTypes": level({ update: [COMPANY] }),
        ...employeesCreate
      }
    ],
    [
      "Create on every other People page",
      {
        ...accountsEdit,
        "people.timecards": level({ create: [COMPANY] }),
        "people.attributes": level({ create: [COMPANY] }),
        "people.departments": level({ create: [COMPANY] }),
        "people.holidays": level({ create: [COMPANY] }),
        "people.shifts": level({ create: [COMPANY] }),
        "people.payrollTotals": level({ create: [COMPANY] })
      }
    ],
    ["unreadable claims", null]
  ])("refuses an inviter with %s", (_label, permissions) => {
    expect(canReAddDeactivatedEmployee(permissions, COMPANY)).toBe(false);
  });
});

const unreachable = () => {
  throw new Error("must not be reached");
};

/** A user in COMPANY holding `permissions`; nothing may be read or written. */
function userContext(permissions: ExpandedClaims) {
  return createServiceContext({
    actor: {
      type: "user",
      userId: "usr_admin",
      permissions: pageClaims(permissions),
      role: "employee"
    },
    company: { id: COMPANY, groupId: "grp_1" },
    caller: unreachable as never,
    system: unreachable as never,
    pg: unreachable as never,
    kv: unreachable as never
  });
}

describe("operation guards", () => {
  it("refuses deactivating the caller's own account", async () => {
    const result = await deactivateUsers(
      userContext({
        users: { view: [], create: [], update: [], delete: [COMPANY] }
      }),
      { userIds: ["usr_1", "usr_admin"] }
    );
    expect(expectRefusal(result).category).toBe("rule");
  });

  // An API key authenticates as the key, not a person: there is no signer.
  it("refuses an API key signing the ITAR Rider", async () => {
    const ctx = createServiceContext({
      actor: {
        type: "apiKey",
        createdBy: "usr_admin",
        permissions: pageClaims({
          users: { view: [], create: [], update: [COMPANY], delete: [] }
        })
      },
      company: { id: COMPANY, groupId: "grp_1" },
      caller: {} as never,
      system: unreachable as never,
      pg: unreachable as never,
      kv: unreachable as never
    });
    const result = await certifyItarEntity(ctx, {
      authorityToBind: true,
      acceptRider: true,
      fullLegalName: "Pat Doe",
      title: "CEO",
      complianceContact: "export@example.com"
    });
    expect(expectRefusal(result).category).toBe("forbidden");
  });
});

type ModuleGrants = Record<
  string,
  Partial<Record<"view" | "create" | "update" | "delete", string[]>>
>;

/** Grants written per module, as every page of the module holds them. */
const claimsOf = (modules: ModuleGrants): ExpandedClaims =>
  pageClaims(
    Object.fromEntries(
      Object.entries(modules).map(([module, actions]) => [
        module,
        { view: [], create: [], update: [], delete: [], ...actions }
      ])
    )
  );

const usersScopes = (actions: Partial<Record<string, string[]>>) => ({
  users: { view: [], create: [], update: [], delete: [], ...actions }
});

/** An API key of COMPANY holding `scopes`; nothing may be read or written. */
const keyContext = (scopes: ModuleGrants) =>
  createServiceContext({
    actor: {
      type: "apiKey",
      createdBy: "usr_admin",
      permissions: claimsOf(scopes)
    },
    company: { id: COMPANY, groupId: "grp_1" },
    caller: unreachable as never,
    system: unreachable as never,
    pg: unreachable as never,
    kv: unreachable as never
  });

describe("API key scopes beyond the gate", () => {
  // A first-time invite inserts the employee under RLS, and a re-add checks
  // the key creator's claims: the key itself must hold both.
  it("refuses an invite from a key with Create on Accounts alone", async () => {
    const result = await inviteEmployee(
      keyContext(usersScopes({ create: [COMPANY] })),
      {
        email: "new@example.com",
        firstName: "Pat",
        lastName: "Doe",
        employeeType: "et_1",
        locationId: "loc_1"
      }
    );
    expect(expectRefusal(result).category).toBe("forbidden");
  });

  // A read-only key must not write.
  it("refuses a group change from a key with View on Groups alone", async () => {
    const result = await updateGroup(
      keyContext(usersScopes({ view: [COMPANY] })),
      { id: "grp_x", name: "Welders", selections: ["user_usr_1"] }
    );
    expect(expectRefusal(result).category).toBe("forbidden");
  });
});

// The checks Revoke, Resend and Deactivate make on what `readCompanyTies` read.
describe("checks on a user's ties to the company", () => {
  const NO_ACCOUNTS = { employee: false, customer: false, supplier: false };
  const tie = (overrides: Partial<CompanyTie> = {}): CompanyTie => ({
    userId: "usr_1",
    email: "usr_1@example.com",
    isMember: false,
    accounts: { ...NO_ACCOUNTS, employee: true },
    invite: {
      id: "inv_1",
      role: "employee",
      acceptedAt: null,
      revokedAt: null
    },
    ...overrides
  });
  const ACCEPTED = "2026-11-01T00:00:00Z";
  const REVOKED = "2026-11-02T00:00:00Z";

  describe("revocableInvites", () => {
    it("takes pending and earlier revoked invites", () => {
      const ties = [
        tie(),
        tie({
          userId: "usr_2",
          invite: {
            id: "inv_2",
            role: "employee",
            acceptedAt: null,
            revokedAt: REVOKED
          }
        })
      ];
      expect(expectOk(revocableInvites(ties, ["usr_1", "usr_2"]))).toEqual([
        { userId: "usr_1", inviteId: "inv_1", revokedAt: null },
        { userId: "usr_2", inviteId: "inv_2", revokedAt: REVOKED }
      ]);
    });

    it.each([
      ["an id that names no one", [tie()], ["usr_1", "usr_9"]],
      ["a user with no tie here", [tie({ invite: null })], ["usr_1"]]
    ])("does not find %s", (_label, ties, ids) => {
      const error = expectRefusal(revocableInvites(ties, ids));
      expect(error?.category).toBe("notFound");
      expect(error?.message).toBe("User not found");
    });

    it("names every user it refuses", () => {
      const error = expectRefusal(
        revocableInvites(
          [
            tie({ isMember: true }),
            tie({
              userId: "usr_2",
              email: "usr_2@example.com",
              invite: {
                id: "inv_2",
                role: "employee",
                acceptedAt: ACCEPTED,
                revokedAt: REVOKED
              }
            }),
            tie({
              userId: "usr_3",
              email: "usr_3@example.com",
              invite: {
                id: "inv_3",
                role: "employee",
                acceptedAt: ACCEPTED,
                revokedAt: null
              }
            })
          ],
          ["usr_1", "usr_2", "usr_3"]
        )
      );
      expect(error?.category).toBe("rule");
      for (const id of ["usr_1", "usr_2", "usr_3"]) {
        expect(error?.message).toContain(`${id}@example.com`);
      }
    });
  });

  describe("reinviteRevocations", () => {
    it("answers each user's revocation", () => {
      const ties = [
        tie({
          invite: {
            id: "inv_1",
            role: "employee",
            acceptedAt: ACCEPTED,
            revokedAt: REVOKED
          }
        }),
        tie({ userId: "usr_2" })
      ];
      expect([
        ...reinviteRevocations(ties, ["usr_1", "usr_2"]).unwrap()
      ]).toEqual([
        ["usr_1", REVOKED],
        ["usr_2", null]
      ]);
    });

    it.each([
      [
        "an id that names no one",
        [tie()],
        ["usr_1", "usr_9"],
        "User not found"
      ],
      [
        "a user with no invite here",
        [tie({ invite: null })],
        ["usr_1"],
        "No invite record found for user"
      ]
    ])("does not find %s", (_label, ties, ids, message) => {
      const error = expectRefusal(reinviteRevocations(ties, ids));
      expect(error?.category).toBe("notFound");
      expect(error?.message).toBe(message);
    });

    it("refuses an active account", () => {
      const error = expectRefusal(
        reinviteRevocations([tie({ isMember: true })], ["usr_1"])
      );
      expect(error?.category).toBe("rule");
      expect(error?.message).toContain("usr_1@example.com");
    });

    it("refuses a contact whose customer account was deactivated", () => {
      const error = expectRefusal(
        reinviteRevocations(
          [
            tie({
              accounts: NO_ACCOUNTS,
              invite: {
                id: "inv_1",
                role: "customer",
                acceptedAt: ACCEPTED,
                revokedAt: REVOKED
              }
            })
          ],
          ["usr_1"]
        )
      );
      expect(error?.category).toBe("rule");
      expect(error?.message).toContain("usr_1@example.com");
    });
  });

  describe("companyUsersRefusal", () => {
    it.each([
      [
        "a membership",
        tie({ isMember: true, accounts: NO_ACCOUNTS, invite: null })
      ],
      ["an account", tie({ invite: null })],
      ["an invite", tie({ accounts: NO_ACCOUNTS })]
    ])("takes a user with %s here", (_label, userTie) => {
      expect(companyUsersRefusal([userTie], ["usr_1"])).toBeNull();
    });

    it.each([
      ["an id that names no one", [tie()], ["usr_1", "usr_9"]],
      [
        "a user with no tie here",
        [tie({ accounts: NO_ACCOUNTS, invite: null })],
        ["usr_1"]
      ]
    ])("does not find %s", (_label, ties, ids) => {
      expect(companyUsersRefusal(ties, ids)?.category).toBe("notFound");
    });
  });
});

describe("portal invites from an API key", () => {
  // The account and the contact's user link are written under RLS.
  it.each([
    [
      "customer",
      () =>
        inviteCustomerContact(keyContext(usersScopes({ create: [COMPANY] })), {
          customerContactId: "cc_1",
          customerId: "cus_1"
        })
    ],
    [
      "supplier",
      () =>
        inviteSupplierContact(keyContext(usersScopes({ create: [COMPANY] })), {
          supplierContactId: "sc_1",
          supplierId: "sup_1"
        })
    ]
  ])(
    "refuses a %s invite from a key with Create on Accounts alone",
    async (_label, invite) => {
      const result = await invite();
      expect(expectRefusal(result).category).toBe("forbidden");
    }
  );
});

describe("pinResetRefusal", () => {
  const grant = (
    subject: Grant["subject"],
    module: string,
    page: string | null,
    level: Level
  ): Grant => ({ subject, module, page, level });
  const user = (grants: Grant[], admin = false) => ({
    type: "user" as const,
    userId: "usr_actor",
    role: "employee" as const,
    permissions: claimsFor({ role: "employee", admin, grants }, COMPANY)
      .permissions
  });
  const target = (
    type: { systemType: string | null; isConsoleOperator: boolean },
    grants: Grant[],
    admin = false
  ) => ({
    ...type,
    employeeTypeCompanyId: COMPANY,
    admin,
    levels: PAGES.map((page) => ({
      page: page.id,
      level: levelOf({ admin, grants }, page.id).level
    }))
  });
  const operatorType = {
    systemType: "Console Operator",
    isConsoleOperator: true
  };
  // The Console Operator type's grants (`CONSOLE_OPERATOR_GRANTS`, @carbon/ee).
  const operatorGrants = (subject: Grant["subject"]) => [
    grant(subject, "Production", null, "Edit"),
    grant(subject, "Inventory", null, "Edit"),
    grant(subject, "Quality", null, "Edit"),
    grant(subject, "Resources", null, "View"),
    grant(subject, "People", null, "View")
  ];
  const operatorsEdit = grant("role", "Users", "users.operators", "Edit");
  const accountsEdit = grant("role", "Users", "users.accounts", "Edit");
  const peopleEdit = grant("role", "Settings", "settings.people", "Edit");

  it("refuses a non-Admin resetting an Admin's PIN", () => {
    const admin = target(
      { systemType: "Admin", isConsoleOperator: false },
      [],
      true
    );
    expect(
      pinResetRefusal({
        actor: user([operatorsEdit, accountsEdit, peopleEdit]),
        actorIsAdmin: false,
        companyId: COMPANY,
        target: admin
      })
    ).toBe("Only an Admin can reset an Admin's PIN");
  });

  it("refuses a non-Admin holding Full on every module resetting an Admin's PIN", () => {
    const everything = MODULES.map((module) =>
      grant("role", module.enum, null, "Full")
    );
    expect(
      pinResetRefusal({
        actor: user(everything),
        actorIsAdmin: false,
        companyId: COMPANY,
        target: target(
          { systemType: "Admin", isConsoleOperator: false },
          [],
          true
        )
      })
    ).toBe("Only an Admin can reset an Admin's PIN");
  });

  it("refuses Operators Edit alone resetting an operator moved to another type", () => {
    // Still flagged a console operator, but no longer the Console Operator
    // type, and holding nothing the actor lacks.
    const raised = target({ systemType: null, isConsoleOperator: true }, [
      grant("role", "Users", "users.operators", "View")
    ]);
    expect(
      pinResetRefusal({
        actor: user([operatorsEdit]),
        actorIsAdmin: false,
        companyId: COMPANY,
        target: raised
      })
    ).toMatch(/not a console operator/);
  });

  it("refuses Operators and People Edit without Accounts Edit resetting a non-operator", () => {
    const employee = target({ systemType: null, isConsoleOperator: false }, [
      grant("role", "Users", "users.operators", "View")
    ]);
    expect(
      pinResetRefusal({
        actor: user([operatorsEdit, peopleEdit]),
        actorIsAdmin: false,
        companyId: COMPANY,
        target: employee
      })
    ).toMatch(/not a console operator/);
    expect(
      pinResetRefusal({
        actor: user([operatorsEdit, accountsEdit, peopleEdit]),
        actorIsAdmin: false,
        companyId: COMPANY,
        target: employee
      })
    ).toBeNull();
  });

  // The Employees "Set Console PIN" item checks the same constant.
  it("admits a non-operator's reset with exactly nonOperatorPinResetPermission, and no fewer", () => {
    const gate = Object.entries(nonOperatorPinResetPermission).map(
      ([page, level]) =>
        grant(
          "role",
          MODULES.find((m) => m.id === page.split(".")[0])!.enum,
          page,
          level
        )
    );
    expect(gate.length).toBeGreaterThan(1);
    const employee = target({ systemType: null, isConsoleOperator: false }, []);
    const reset = (grants: Grant[]) =>
      pinResetRefusal({
        actor: user([operatorsEdit, ...grants]),
        actorIsAdmin: false,
        companyId: COMPANY,
        target: employee
      });
    expect(reset(gate)).toBeNull();
    for (const missing of gate) {
      expect(reset(gate.filter((g) => g !== missing))).toMatch(
        /not a console operator/
      );
    }
  });

  it("refuses resetting the PIN of someone holding more than the actor", () => {
    expect(
      pinResetRefusal({
        actor: user([operatorsEdit]),
        actorIsAdmin: false,
        companyId: COMPANY,
        target: target(operatorType, operatorGrants("role"))
      })
    ).toMatch(/more access than you/);
  });

  it("allows Operators Edit resetting a real console operator's PIN", () => {
    expect(
      pinResetRefusal({
        actor: user([operatorsEdit, ...operatorGrants("role")]),
        actorIsAdmin: false,
        companyId: COMPANY,
        target: target(operatorType, operatorGrants("role"))
      })
    ).toBeNull();
  });

  it("allows an Admin resetting anyone's PIN", () => {
    const admin = user([], true);
    for (const someone of [
      target({ systemType: "Admin", isConsoleOperator: false }, [], true),
      target({ systemType: null, isConsoleOperator: true }, [
        grant("person", "Accounting", null, "Full")
      ]),
      target(operatorType, operatorGrants("role"))
    ]) {
      expect(
        pinResetRefusal({
          actor: admin,
          actorIsAdmin: true,
          companyId: COMPANY,
          target: someone
        })
      ).toBeNull();
    }
  });
});
