// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import {
  onshapeGrantPatch,
  onshapeSettingsPatch,
  onshapeTokenPatch
} from "./state";

function touchedPaths(patch: {
  metadata?: object;
  secrets?: object;
  removeMetadata?: string[];
  removeSecrets?: string[];
}) {
  return [
    ...Object.keys(patch.metadata ?? {}),
    ...Object.keys(patch.secrets ?? {}),
    ...(patch.removeMetadata ?? []),
    ...(patch.removeSecrets ?? [])
  ];
}

describe("onshapeSettingsPatch", () => {
  it("clears a field saved empty", () => {
    expect(
      onshapeSettingsPatch("onshape-government", { baseUrl: "" }).removeMetadata
    ).toEqual(["baseUrl"]);
  });

  it("vaults a new Government client secret and keeps the old one when left empty", () => {
    expect(
      onshapeSettingsPatch("onshape-government", { clientSecret: "new" })
        .secrets
    ).toEqual({ clientSecret: "new" });
    expect(
      touchedPaths(
        onshapeSettingsPatch("onshape-government", { clientSecret: "" })
      )
    ).toEqual([]);
  });
});

describe("onshapeTokenPatch", () => {
  it("touches only credential paths", () => {
    const patch = onshapeTokenPatch({
      accessToken: "a",
      refreshToken: "r",
      expiresAt: "2026-10-01T00:00:00.000Z"
    });
    expect(
      touchedPaths(patch).every((path) => path.startsWith("credentials."))
    ).toBe(true);
  });
});

describe("onshapeGrantPatch", () => {
  const grant = {
    accessToken: "a",
    expiresAt: "2026-10-01T00:00:00.000Z",
    scope: "OAuth2Read",
    baseUrl: "https://cad.onshape.com",
    updatedBy: "u"
  };

  it("turns asset sync off for a read-only grant and drops the old refresh token", () => {
    const patch = onshapeGrantPatch({ ...grant, canWrite: false });
    expect(patch.metadata.assetSyncEnabled).toBe(false);
    expect(patch.removeSecrets).toEqual(["credentials.refreshToken"]);
    expect(patch.removeMetadata).toEqual(["onshapeCompanyId"]);
  });

  it("leaves asset sync and the property map untouched for a write grant", () => {
    const patch = onshapeGrantPatch({
      ...grant,
      canWrite: true,
      refreshToken: "r"
    });
    expect(touchedPaths(patch)).not.toContain("assetSyncEnabled");
    expect(touchedPaths(patch)).not.toContain("propertyMap");
    expect(patch.removeSecrets).toEqual([]);
  });
});
