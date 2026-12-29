// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import {
  MOUNT_CHANGE_MAX_WAITS,
  mountChangeEntityType,
  mountChangePushGate,
  mountPushOnChangeByType
} from "./change-push";
import type { MountPublishRecord } from "./types";

const customer = {
  id: "c1",
  companyId: "co",
  readableId: "C-1",
  name: "Acme",
  website: null,
  embedding: null,
  updatedAt: "2026-06-01T10:00:00.000Z"
};

const part = {
  id: "i1",
  companyId: "co",
  readableId: "P-1",
  name: "Bracket",
  type: "Part",
  active: true,
  revision: "0",
  description: "Steel"
};

const update = (
  table: string,
  old: Record<string, unknown>,
  next: Record<string, unknown>
) => ({ table, operation: "UPDATE" as const, old, new: next });

describe("mountChangeEntityType", () => {
  it("asks for a push of the entity type a new customer, supplier or part stales", () => {
    expect(
      mountChangeEntityType({
        table: "customer",
        operation: "INSERT",
        old: null,
        new: customer
      })
    ).toBe("customer");
    expect(
      mountChangeEntityType({
        table: "supplier",
        operation: "INSERT",
        old: null,
        new: customer
      })
    ).toBe("supplier");
    expect(
      mountChangeEntityType({
        table: "item",
        operation: "INSERT",
        old: null,
        new: part
      })
    ).toBe("item");
  });

  it("asks for a push when a field Mount receives changes", () => {
    expect(
      mountChangeEntityType(
        update("customer", customer, { ...customer, name: "Acme GmbH" })
      )
    ).toBe("customer");
    expect(
      mountChangeEntityType(
        update("customer", customer, { ...customer, website: "acme.test" })
      )
    ).toBe("customer");
    expect(
      mountChangeEntityType(update("item", part, { ...part, active: false }))
    ).toBe("item");
    expect(
      mountChangeEntityType(update("item", part, { ...part, revision: "A" }))
    ).toBe("item");
  });

  it("stales the customer or supplier when its tax row's ids change", () => {
    const tax = {
      customerId: "c1",
      companyId: "co",
      taxId: null,
      vatNumber: null
    };
    expect(
      mountChangeEntityType(
        update("customerTax", tax, { ...tax, vatNumber: "DE123" })
      )
    ).toBe("customer");
    expect(
      mountChangeEntityType(update("supplierTax", tax, { ...tax, taxId: "9" }))
    ).toBe("supplier");
  });

  it("asks for nothing when only fields Mount does not receive change", () => {
    // The embedding job's write after a name edit.
    expect(
      mountChangeEntityType(
        update("customer", customer, {
          ...customer,
          embedding: "[0.1,0.2]",
          updatedAt: "2026-06-01T10:00:05.000Z"
        })
      )
    ).toBeNull();
    expect(
      mountChangeEntityType(
        update("item", part, { ...part, description: "Aluminium" })
      )
    ).toBeNull();
  });

  it("asks for nothing for an item that is not a part", () => {
    const material = { ...part, type: "Material" };
    expect(
      mountChangeEntityType({
        table: "item",
        operation: "INSERT",
        old: null,
        new: material
      })
    ).toBeNull();
    expect(
      mountChangeEntityType(
        update("item", material, { ...material, name: "Sheet" })
      )
    ).toBeNull();
  });

  it("asks for nothing on a delete or for a table that is not a source", () => {
    expect(
      mountChangeEntityType({
        table: "customer",
        operation: "DELETE",
        old: customer,
        new: null
      })
    ).toBeNull();
    expect(
      mountChangeEntityType({
        table: "job",
        operation: "INSERT",
        old: null,
        new: customer
      })
    ).toBeNull();
  });
});

describe("isMountPushOnChangeEnabled", () => {
  it("is off for every entity type when nothing was ever turned on", () => {
    expect(mountPushOnChangeByType(undefined)).toEqual({
      customer: false,
      supplier: false,
      item: false
    });
    expect(mountPushOnChangeByType({ ncSync: true })).toEqual({
      customer: false,
      supplier: false,
      item: false
    });
  });

  it("is on only for the entity types whose switch stored true", () => {
    expect(
      mountPushOnChangeByType({
        pushOnChange: { customer: true, supplier: false }
      })
    ).toEqual({ customer: true, supplier: false, item: false });
  });
});

describe("mountChangePushGate", () => {
  const NOW = "2026-06-01T12:00:00.000Z";
  const record = (
    status: MountPublishRecord["status"],
    at: string
  ): MountPublishRecord => ({
    status,
    trigger: "change",
    runId: "run",
    requestId: null,
    startedAt: at,
    at,
    created: 0,
    updated: 0,
    more: false,
    ambiguous: [],
    failed: [],
    warnings: [],
    error: null,
    deferred: []
  });
  const gate = (
    overrides: Partial<Parameters<typeof mountChangePushGate>[0]> = {}
  ) =>
    mountChangePushGate({
      active: true,
      metadata: { pushOnChange: { customer: true } },
      entityType: "customer",
      record: undefined,
      now: NOW,
      waits: 0,
      ...overrides
    });

  it("does nothing while the integration is inactive or push on change is off for the type", () => {
    expect(gate({ active: false })).toBe("off");
    expect(gate({ metadata: {} })).toBe("off");
    expect(gate({ entityType: "item" })).toBe("off");
  });

  it("goes on when no push of the entity type is running", () => {
    expect(gate()).toBe("go");
    expect(
      gate({ record: record("completed", "2026-06-01T11:59:00.000Z") })
    ).toBe("go");
  });

  it("waits while a push of the entity type is running", () => {
    expect(
      gate({ record: record("running", "2026-06-01T11:59:00.000Z") })
    ).toBe("wait");
  });

  it("stops waiting for a run whose record has not moved in 15 minutes", () => {
    expect(
      gate({ record: record("running", "2026-06-01T11:44:59.000Z") })
    ).toBe("go");
  });

  it("stops waiting after the last check", () => {
    expect(
      gate({
        record: record("running", "2026-06-01T11:59:00.000Z"),
        waits: MOUNT_CHANGE_MAX_WAITS
      })
    ).toBe("go");
  });
});
