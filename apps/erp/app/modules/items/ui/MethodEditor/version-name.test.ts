// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { methodVersionName } from "./version-name";

describe("methodVersionName", () => {
  it("names an Active or Archived version by its label", () => {
    expect(methodVersionName({ status: "Active", versionLabel: "1.0.0" })).toBe(
      "v1.0.0"
    );
    expect(
      methodVersionName({ status: "Archived", versionLabel: "2.3.1" })
    ).toBe("v2.3.1");
  });

  it("names a Draft by the label it takes when made Active", () => {
    expect(
      methodVersionName({
        status: "Draft",
        versionLabel: null,
        nextRelease: { versionLabel: "1.1.0" }
      })
    ).toBe("v1.1.0");
  });

  it("names a first Draft v1.0.0", () => {
    expect(
      methodVersionName({
        status: "Draft",
        versionLabel: null,
        nextRelease: null
      })
    ).toBe("v1.0.0");
  });

  it("gives no name to a Draft whose next release is not known", () => {
    expect(
      methodVersionName({ status: "Draft", versionLabel: null })
    ).toBeNull();
  });

  it("gives no name to a released version without a label", () => {
    expect(
      methodVersionName({ status: "Active", versionLabel: null })
    ).toBeNull();
  });

  it("names a trial by the name its author gave it", () => {
    expect(
      methodVersionName({
        status: "Draft",
        versionLabel: null,
        nextRelease: { versionLabel: "1.1.0" },
        trialName: "Torque at 28"
      })
    ).toBe("Torque at 28");
  });
});
