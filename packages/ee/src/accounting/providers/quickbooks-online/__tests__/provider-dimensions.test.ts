// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { jsonResponse, qboProvider } from "../../provider-test-fixture";
import {
  QBO_DIMENSION_TARGET_CLASS,
  QBO_DIMENSION_TARGET_DEPARTMENT
} from "../provider";

const REALM_ID = "9130357849328710";

function faultResponse(): Response {
  return jsonResponse(
    {
      Fault: {
        Error: [
          {
            Message: "Feature Not Supported",
            Detail: "Class tracking is not enabled for this company.",
            code: "500"
          }
        ],
        type: "ValidationFault"
      }
    },
    400
  );
}

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  fetchMock.mockReset();
});

describe("QboProvider dimension entities (Class / Department)", () => {
  it("declares the 2-slot structural cap (one ClassRef + one DepartmentRef per line)", () => {
    expect(qboProvider().capabilities.maxJournalDimensionSlots).toBe(2);
  });

  it("lists active classes via /query", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        QueryResponse: {
          Class: [{ Id: "300", SyncToken: "0", Name: "Atlanta", Active: true }]
        }
      })
    );

    const classes = await qboProvider().listClasses();
    expect(classes).toEqual([
      { Id: "300", SyncToken: "0", Name: "Atlanta", Active: true }
    ]);
    expect(decodeURIComponent(String(fetchMock.mock.calls[0]?.[0]))).toContain(
      "SELECT * FROM Class WHERE Active = true"
    );
  });

  it("returns [] instead of hard-failing when the Intuit plan has the feature off", async () => {
    fetchMock.mockResolvedValueOnce(faultResponse());
    await expect(qboProvider().listClasses()).resolves.toEqual([]);

    fetchMock.mockResolvedValueOnce(faultResponse());
    await expect(qboProvider().listDepartments()).resolves.toEqual([]);
  });

  it("creates a Class by NAME (dimension autoCreate)", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ Class: { Id: "301", SyncToken: "0", Name: "Boston" } })
    );

    const created = await qboProvider().createClass({ Name: "Boston" });
    expect(created.Id).toBe("301");

    const url = String(fetchMock.mock.calls[0]?.[0]);
    expect(url).toContain(`/v3/company/${REALM_ID}/class`);
    expect(fetchMock.mock.calls[0]?.[1]?.method).toBe("POST");
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({
      Name: "Boston"
    });
  });

  it("creates a Department by NAME (dimension autoCreate)", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        Department: { Id: "500", SyncToken: "0", Name: "Operations" }
      })
    );

    const created = await qboProvider().createDepartment({
      Name: "Operations"
    });
    expect(created.Id).toBe("500");
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain(
      `/v3/company/${REALM_ID}/department`
    );
  });
});

describe("QboProvider.journalDimensionTargets", () => {
  it("offers class + department when both probe queries succeed (even with zero values yet)", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ QueryResponse: {} })) // Class probe: feature on, no rows
      .mockResolvedValueOnce(jsonResponse({ QueryResponse: {} })); // Department probe

    const targets = await qboProvider().journalDimensionTargets();
    expect(targets).toEqual([
      { id: QBO_DIMENSION_TARGET_CLASS, label: "Class" },
      { id: QBO_DIMENSION_TARGET_DEPARTMENT, label: "Department" }
    ]);
  });

  it("omits a target whose feature the org does not have (query error, not hard-fail)", async () => {
    fetchMock
      .mockResolvedValueOnce(faultResponse()) // Class probe fails
      .mockResolvedValueOnce(jsonResponse({ QueryResponse: {} }));

    const targets = await qboProvider().journalDimensionTargets();
    expect(targets).toEqual([
      { id: QBO_DIMENSION_TARGET_DEPARTMENT, label: "Department" }
    ]);
  });
});
