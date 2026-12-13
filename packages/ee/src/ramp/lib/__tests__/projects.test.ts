// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import {
  buildProjectFieldBody,
  buildProjectOptionsBody,
  desiredProjectOptions,
  type RampProjectOption
} from "../projects";

describe("buildProjectFieldBody", () => {
  it("creates a splittable single-choice field keyed by carbon-project", () => {
    expect(buildProjectFieldBody("Project")).toEqual({
      id: "carbon-project",
      name: "Project",
      display_name: "Project",
      input_type: "SINGLE_CHOICE",
      is_splittable: true
    });
  });
});

describe("buildProjectOptionsBody", () => {
  it("uses the Carbon project.id as the option external id", () => {
    const options: RampProjectOption[] = [{ id: "prj_a", value: "Apollo" }];
    expect(buildProjectOptionsBody("field-ramp-id", options)).toEqual({
      field_id: "field-ramp-id",
      options: [{ id: "prj_a", value: "Apollo" }]
    });
  });
});

describe("desiredProjectOptions", () => {
  it("pushes every project", () => {
    expect(
      desiredProjectOptions([
        { id: "prj_a", name: "Apollo" },
        { id: "prj_b", name: "Borealis" }
      ])
    ).toEqual([
      { id: "prj_a", value: "Apollo" },
      { id: "prj_b", value: "Borealis" }
    ]);
  });
});
