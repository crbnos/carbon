// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import {
  buildLineCodingSelections,
  codeSelections,
  RAMP_COST_CENTER_FIELD_ID,
  RAMP_GL_ACCOUNT_FIELD_ID,
  RAMP_PROJECT_FIELD_ID
} from "../coding";

const glAccount = (externalId: string) => ({
  external_id: externalId,
  category_info: { type: "GL_ACCOUNT", external_id: "gl-account" }
});

// A custom field has no `type` at creation, so Ramp reports its selections as
// OTHER — the field is recognised by its external id, never by the type enum.
const carbonCostCenter = (externalId: string) => ({
  external_id: externalId,
  category_info: { type: "OTHER", external_id: RAMP_COST_CENTER_FIELD_ID }
});

const carbonProject = (externalId: string) => ({
  external_id: externalId,
  category_info: { type: "OTHER", external_id: RAMP_PROJECT_FIELD_ID }
});

describe("codeSelections", () => {
  it("first selection wins for each field", () => {
    expect(
      codeSelections([
        glAccount("acct_first"),
        glAccount("acct_second"),
        carbonCostCenter("cc_first"),
        carbonCostCenter("cc_second"),
        carbonProject("prj_first"),
        carbonProject("prj_second")
      ])
    ).toEqual({
      accountId: "acct_first",
      costCenterId: "cc_first",
      projectId: "prj_first"
    });
  });

  it("skips selections without an external id", () => {
    expect(
      codeSelections([
        { external_id: null, category_info: { type: "GL_ACCOUNT" } },
        { category_info: { external_id: RAMP_COST_CENTER_FIELD_ID } },
        { category_info: { external_id: RAMP_PROJECT_FIELD_ID } }
      ])
    ).toEqual({ accountId: null, costCenterId: null, projectId: null });
  });
});

describe("buildLineCodingSelections (outbound write shape)", () => {
  const pushed = {
    pushedAccountIds: new Map([["acct_travel", "acct_travel"]]),
    pushedCostCenterIds: new Map([["cc_apollo", "cc_apollo"]]),
    pushedProjectIds: new Map([["prj_apollo", "prj_apollo"]])
  };

  it("codes the GL account, cost center, and project when all are pushed", () => {
    expect(
      buildLineCodingSelections(
        {
          accountId: "acct_travel",
          costCenterId: "cc_apollo",
          projectId: "prj_apollo"
        },
        pushed
      )
    ).toEqual([
      {
        field_external_id: RAMP_GL_ACCOUNT_FIELD_ID,
        field_option_external_id: "acct_travel"
      },
      {
        field_external_id: RAMP_COST_CENTER_FIELD_ID,
        field_option_external_id: "cc_apollo"
      },
      {
        field_external_id: RAMP_PROJECT_FIELD_ID,
        field_option_external_id: "prj_apollo"
      }
    ]);
  });

  it("omits an account/cost center/project Carbon has not pushed (fail-soft, never 422)", () => {
    expect(
      buildLineCodingSelections(
        {
          accountId: "acct_unknown",
          costCenterId: "cc_unknown",
          projectId: "prj_unknown"
        },
        pushed
      )
    ).toEqual([]);
  });
});
