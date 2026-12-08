// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { asJobSource } from "./events";
import { workEventId } from "./idempotency";

describe("workEventId", () => {
  const occurrence = {
    event: "job_released",
    companyId: "co_1",
    recordId: "job_1"
  };

  // RFC 4122 v5 ids, from Python's uuid.uuid5 over the same name. The long
  // company id takes SHA-1 past one 64-byte block.
  it.each([
    [{}, "ed5d35b5-14a4-5a25-aca2-1226c8b4faaf"],
    [{ discriminator: 2 }, "f8629cf1-868e-5bff-9592-1ac4490c4447"],
    [{ companyId: "c".repeat(200) }, "330e2df8-de44-5c4b-88d1-d46386dfe382"]
  ])("is the v5 UUID of the occurrence: %o", (overrides, id) => {
    expect(workEventId({ ...occurrence, ...overrides })).toBe(id);
  });

  it("separates companies, so one tenant cannot collide with another", () => {
    expect(workEventId(occurrence)).not.toBe(
      workEventId({ ...occurrence, companyId: "co_2" })
    );
  });

  it("separates events on the same record", () => {
    expect(workEventId(occurrence)).not.toBe(
      workEventId({ ...occurrence, event: "job_completed" })
    );
  });

  it("separates records", () => {
    expect(workEventId(occurrence)).not.toBe(
      workEventId({ ...occurrence, recordId: "job_2" })
    );
  });

  it("treats an omitted, null and undefined discriminator as the same occurrence", () => {
    const base = workEventId(occurrence);
    expect(workEventId({ ...occurrence, discriminator: null })).toBe(base);
    expect(workEventId({ ...occurrence, discriminator: undefined })).toBe(base);
  });

  it("separates repeat work on one record when a discriminator is given", () => {
    const first = workEventId({ ...occurrence, discriminator: 1 });
    const second = workEventId({ ...occurrence, discriminator: 2 });
    expect(first).not.toBe(second);
  });

  it("does not let a discriminator forge a different record", () => {
    // "job_1" + "2" must not equal "job_12" + "" — the separator prevents it.
    expect(workEventId({ ...occurrence, discriminator: "2" })).not.toBe(
      workEventId({ ...occurrence, recordId: "job_12" })
    );
  });
});

describe("asJobSource", () => {
  it("passes a real source through", () => {
    expect(asJobSource("kanban")).toBe("kanban");
  });

  // insertJob is an MCP tool and the generated schema types this field as {},
  // so an agent can send anything. Without narrowing it lands in the analytics
  // enum permanently.
  it("narrows anything else to unknown", () => {
    for (const bad of ["banana", "", null, undefined, 7, {}, ["erp"]]) {
      expect(asJobSource(bad)).toBe("unknown");
    }
  });
});
