// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { runInRequestContext } from "@carbon/logger/context.server";
import { RouterContextProvider } from "react-router";
import { beforeEach, describe, expect, it } from "vitest";
import { recordedLogs, recordLogs } from "../../../logger/src/log-test-fixture";
import {
  type AuthEvent,
  logApiKeyAccessChange,
  logAuthEvent,
  logOwnershipTransfer,
  logPermissionChange,
  logPermissionDenied,
  logRoleAccessChange,
  logRoleChange
} from "./auth-events.server";

const COMPANY = "cmp_1";
const OTHER = "cmp_2";

beforeEach(recordLogs);

/** The one audit event the test emitted, as it reaches the log. */
function auditEvent() {
  expect(recordedLogs()).toHaveLength(1);
  return recordedLogs()[0]!.properties;
}

describe("logAuthEvent", () => {
  it.each<[AuthEvent, string, string]>([
    ["login_success", "success", "info"],
    ["logout", "success", "info"],
    ["permission_changed", "success", "info"],
    ["login_failed", "failure", "warning"],
    ["login_rate_limited", "failure", "warning"],
    ["login_locked", "failure", "warning"],
    ["mfa_challenge_failed", "failure", "warning"],
    ["permission_denied", "failure", "warning"]
  ])("records %s as a %s, at %s", (event, outcome, level) => {
    logAuthEvent(event, { actor: "a@x.com", ip: "203.0.113.7" });
    expect(auditEvent()).toEqual({
      authEvent: event,
      outcome,
      actor: "a@x.com",
      ip: "203.0.113.7"
    });
    expect(recordedLogs()[0]?.level).toBe(level);
  });
});

describe("logPermissionDenied", () => {
  const denial = (reason: string) => ({
    actor: "a@x.com",
    userId: "usr_1",
    companyId: COMPANY,
    reason
  });
  const inOneRequest = (fn: () => void) =>
    runInRequestContext(new RouterContextProvider(), fn);

  // An index route's loader runs once in middleware and again in the loader
  // phase when it is refused (`redirectBeforeLoaders`).
  it("records each refusal once per request, however often it is checked", () => {
    const orders = denial('{"gate":{"sales.orders":"View"}}');
    const quotes = denial('{"gate":{"sales.quotes":"View"}}');
    inOneRequest(() => {
      logPermissionDenied(orders);
      logPermissionDenied(orders);
      logPermissionDenied(quotes);
    });
    expect(recordedLogs().map((line) => line.properties)).toEqual([
      { authEvent: "permission_denied", outcome: "failure", ...orders },
      { authEvent: "permission_denied", outcome: "failure", ...quotes }
    ]);
  });
});

describe("logPermissionChange", () => {
  it("emits permission_changed with actor, target, before/after and deltas", () => {
    logPermissionChange({
      actor: "usr_admin",
      targetUserId: "usr_target",
      companyId: COMPANY,
      before: {
        sales_view: [COMPANY, OTHER],
        parts_view: [COMPANY],
        items_view: [OTHER]
      },
      after: {
        sales_view: [COMPANY],
        purchasing_view: [COMPANY],
        quality_view: []
      }
    });

    expect(auditEvent()).toMatchObject({
      authEvent: "permission_changed",
      outcome: "success",
      actor: "usr_admin",
      targetUserId: "usr_target",
      companyId: COMPANY,
      before: ["parts_view", "sales_view"],
      after: ["purchasing_view", "sales_view"],
      granted: ["purchasing_view"],
      revoked: ["parts_view"]
    });
  });

  it("records the source ip when provided", () => {
    logPermissionChange({
      actor: "usr_admin",
      targetUserId: "usr_target",
      companyId: COMPANY,
      ip: "203.0.113.7",
      before: {},
      after: { sales_view: [COMPANY] }
    });
    expect(auditEvent().ip).toBe("203.0.113.7");
  });
});

describe("logRoleChange", () => {
  it("records an employee's permission rows as before, after and revoked", () => {
    const inventory = { module: "Inventory", page: null, level: "Edit" };
    const quotes = { module: "Sales", page: "sales.quotes", level: "None" };
    logRoleChange({
      targetUserId: "usr_target",
      companyId: COMPANY,
      beforeRole: "employee",
      afterRole: null,
      grantsBefore: [inventory, quotes],
      grantsAfter: [quotes],
      reason: "deactivate"
    });
    expect(auditEvent()).toMatchObject({
      actor: "system",
      before: [inventory, quotes],
      after: [quotes],
      revoked: [inventory]
    });
  });

  it("emits role_changed with role transition and revoked permissions on deactivation", () => {
    logRoleChange({
      actor: "usr_admin",
      targetUserId: "usr_target",
      companyId: COMPANY,
      beforeRole: "employee",
      afterRole: null,
      before: { sales_view: [COMPANY, OTHER], parts_view: [COMPANY] },
      after: { sales_view: [OTHER], parts_view: [] },
      ip: "203.0.113.7",
      reason: "deactivate"
    });

    expect(auditEvent()).toMatchObject({
      authEvent: "role_changed",
      outcome: "success",
      actor: "usr_admin",
      targetUserId: "usr_target",
      companyId: COMPANY,
      beforeRole: "employee",
      afterRole: null,
      before: ["parts_view", "sales_view"],
      after: [],
      revoked: ["parts_view", "sales_view"],
      ip: "203.0.113.7",
      reason: "deactivate"
    });
  });

  it("omits the permission summary when no before/after maps are given", () => {
    logRoleChange({
      actor: "usr_admin",
      targetUserId: "usr_target",
      companyId: COMPANY,
      beforeRole: "employee",
      afterRole: null
    });
    expect(auditEvent().before).toBeUndefined();
    expect(auditEvent().after).toBeUndefined();
    expect(auditEvent().beforeRole).toBe("employee");
    expect(auditEvent().afterRole).toBeNull();
  });
});

describe("logRoleAccessChange", () => {
  it("emits role_access_changed with the type, its changes and who they moved", () => {
    const changes = [
      { module: "Sales", page: null, from: "inherit", to: "View" }
    ];
    logRoleAccessChange({
      employeeTypeId: "et_1",
      companyId: COMPANY,
      changes,
      affected: 3
    });
    expect(auditEvent()).toMatchObject({
      authEvent: "role_access_changed",
      actor: "system",
      employeeTypeId: "et_1",
      companyId: COMPANY,
      changes,
      affected: 3
    });
  });
});

describe("logOwnershipTransfer", () => {
  it("names the outgoing owner as the actor and the new owner as the target", () => {
    logOwnershipTransfer({
      actor: "usr_owner",
      companyId: COMPANY,
      companyGroupId: "grp_1",
      toOwnerId: "usr_next"
    });
    expect(auditEvent()).toMatchObject({
      authEvent: "ownership_transferred",
      actor: "usr_owner",
      fromOwnerId: "usr_owner",
      targetUserId: "usr_next",
      companyId: COMPANY,
      companyGroupId: "grp_1"
    });
  });
});

describe("logApiKeyAccessChange", () => {
  it("emits permission_changed with the key and its grant changes", () => {
    const changes = [
      { module: "Sales", page: null, from: "inherit", to: "View" }
    ];
    logApiKeyAccessChange({
      actor: "usr_admin",
      apiKeyId: "key_1",
      companyId: COMPANY,
      changes
    });
    expect(auditEvent()).toMatchObject({
      authEvent: "permission_changed",
      actor: "usr_admin",
      apiKeyId: "key_1",
      companyId: COMPANY,
      changes
    });
  });
});
